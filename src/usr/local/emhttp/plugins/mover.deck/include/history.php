<?php
/* Mover Deck: the history of mover runs.
 *
 * Each run is one small gzipped JSON file in appdata (mover.deck/history), plus an
 * index of their summaries. include/recorder.php writes them; this file reads them.
 *
 * Over HTTP:
 *   GET                       -> {runs: [summaries, newest first], days, recording, live}
 *   GET ?run=<id>             -> one run in full
 *   GET ?live[=all]           -> the run going on now: speed so far, counts, newest files (or all)
 *   POST action=record        -> start recording now if the mover is running (CSRF-checked)
 *
 * Read-only towards the mover: it never starts, stops or changes it.
 */

const MM_STATE    = '/var/run/mover.deck';
const MM_SETTINGS = '/boot/config/plugins/mover.deck/settings.cfg';
const MM_PLUGIN   = '/usr/local/emhttp/plugins/mover.deck';
const MM_DAYS     = [3, 7, 9, 14, 30];

function mm_settings() {
  $s = @parse_ini_file(MM_SETTINGS) ?: [];
  $days = (int)($s['days'] ?? 9);
  return [
    'menu' => ($s['menu'] ?? 'yes') === 'no' ? 'no' : 'yes',
    'main' => ($s['main'] ?? 'no') === 'yes' ? 'yes' : 'no',
    'days' => in_array($days, MM_DAYS, true) ? $days : 9,
    'notify' => ($s['notify'] ?? 'yes') === 'no' ? 'no' : 'yes',
    'fix' => ($s['fix'] ?? 'no') === 'yes' ? 'yes' : 'no',
  ];
}

// --- the mover's schedule -----------------------------------------------------------------

// Does a 5-field cron expression fire at $ts (to the minute)?
function mm_cron_match($expr, $ts) {
  $f = preg_split('/\s+/', trim($expr));
  if (count($f) < 5) return false;
  $now = [(int)date('i', $ts), (int)date('G', $ts), (int)date('j', $ts), (int)date('n', $ts), (int)date('w', $ts)];
  $ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  $hit = [];
  foreach ($f as $i => $field) {
    if ($i > 4) break;
    $hit[$i] = false;
    foreach (explode(',', $field) as $part) {
      [$range, $step] = array_pad(explode('/', $part, 2), 2, '1');
      [$lo, $hi] = $range === '*' ? $ranges[$i] : array_pad(explode('-', $range, 2), 2, null);
      $hi ??= $step !== '1' ? $ranges[$i][1] : $lo;
      for ($v = (int)$lo; $v <= (int)$hi; $v += max(1, (int)$step)) {
        if ($v === $now[$i] || ($i === 4 && $v === 7 && $now[4] === 0)) $hit[$i] = true;
      }
    }
  }
  $dom = $f[2] !== '*' && $f[2] !== '?';
  $dow = $f[4] !== '*' && $f[4] !== '?';
  $day = $dom && $dow ? ($hit[2] || $hit[4]) : ($hit[2] && $hit[4]);
  return $hit[0] && $hit[1] && $hit[3] && $day;
}

function mm_mover_schedule() {
  $cfg = @parse_ini_file('/boot/config/share.cfg') ?: [];
  return trim($cfg['shareMoverSchedule'] ?? '');
}

// When the mover's schedule next starts it (to the minute, within 8 days), or null.
function mm_next_run($from = null) {
  $expr = mm_mover_schedule();
  if (!preg_match('/^\S+(\s+\S+){4}$/', $expr)) return null;
  $t = (intdiv($from ?? time(), 60) + 1) * 60;
  for ($i = 0; $i < 8 * 1440; $i++, $t += 60) if (mm_cron_match($expr, $t)) return $t;
  return null;
}

// --- the cache pools the mover empties ----------------------------------------------------
// Share settings: name => [use (yes|no|only|prefer), pool, secondary pool].
function mm_shares() {
  $out = [];
  foreach (glob('/boot/config/shares/*.cfg') ?: [] as $cfg) {
    $ini = @parse_ini_file($cfg) ?: [];
    $out[basename($cfg, '.cfg')] = [$ini['shareUseCache'] ?? 'no', $ini['shareCachePool'] ?? '', $ini['shareCachePool2'] ?? ''];
  }
  return $out;
}

// Each pool the mover moves from: its size and use, and the shares that stay on it (set to
// "only" or "prefer"). The shares' sizes take a walk through every file, so the recorder's
// 30-minute check measures them every few hours (MM_STATE/pools.json); this reads that.
function mm_pools() {
  $shares = mm_shares();
  $pools = [];
  foreach ($shares as [$use, $pool]) if ($use === 'yes' && $pool && is_dir("/mnt/$pool")) $pools[$pool] = true;
  $sizes = mm_read_json(MM_STATE.'/pools.json', []);
  $out = [];
  foreach (array_keys($pools) as $pool) {
    $total = (float)@disk_total_space("/mnt/$pool");
    $free = (float)@disk_free_space("/mnt/$pool");
    $stays = [];
    foreach ($shares as $name => [$use, $p]) {
      if ($p !== $pool || !in_array($use, ['only', 'prefer'], true) || !is_dir("/mnt/$pool/$name")) continue;
      $stays[] = ['share' => $name, 'bytes' => $sizes['stays'][$pool][$name] ?? null];
    }
    usort($stays, fn($a, $b) => ($b['bytes'] ?? 0) <=> ($a['bytes'] ?? 0));
    $out[] = ['pool' => $pool, 'total' => $total, 'used' => max(0, $total - $free), 'free' => $free, 'stays' => $stays, 'measured' => $sizes['t'] ?? null];
  }
  return $out;
}

// --- what the mover left on the pools --------------------------------------------------------

// The folder a file is grouped under: the share and up to two more levels ("Media/Movies/Rose (2026)").
function mm_folder($rel) {
  $p = explode('/', $rel);
  array_pop($p);
  return implode('/', array_slice($p, 0, 3)) ?: $rel;
}

// The files the recorded runs left on a pool that are still there now, each once, with the
// reason from the newest run that listed it: exists (also on the array: the mover never
// overwrites), failed (with the mover's message) or skipped (in use; "streak" = how many of the
// newest runs in a row skipped it). Only the pools are looked at, so no array drive wakes up.
function mm_leftovers($dir, $index) {
  if (!$dir) return [];
  $files = $streak = [];
  $alive = null;
  foreach ($index as $sum) {                                         // newest run first
    $t = $sum['totals'] ?? [];
    if (($t['files'] ?? 0) === 0) continue;                          // processed nothing: says nothing
    $left = ($t['exists'] ?? 0) + ($t['failed'] ?? 0) + ($t['skipped'] ?? 0);
    $skipped = [];
    foreach ($left ? (mm_read_json("$dir/{$sum['id']}.json.gz")['files'] ?? []) : [] as $f) {
      if (($f['result'] ?? '') === 'moved' || empty($f['pool']) || empty($f['rel'])) continue;
      $key = "{$f['pool']}/{$f['rel']}";
      if ($f['result'] === 'skipped') $skipped[$key] = true;
      $files[$key] ??= ['pool' => $f['pool'], 'rel' => $f['rel'], 'result' => $f['result'], 'error' => $f['error'] ?? '', 'run' => $sum['id']];
    }
    $alive = $alive === null ? $skipped : array_intersect_key($alive, $skipped);
    foreach ($alive as $key => $_) $streak[$key] = ($streak[$key] ?? 0) + 1;
  }
  $out = [];
  foreach ($files as $key => $f) {
    if (!preg_match('/^[a-z0-9_-]+$/i', $f['pool']) || str_contains($f['rel'], '..') || !is_file("/mnt/{$f['pool']}/{$f['rel']}")) continue;
    if ($f['result'] === 'skipped') $f['streak'] = $streak[$key] ?? 1;
    $out[] = $f;
  }
  return $out;
}

// The array drive holding the other copy of a file the mover left on a pool. unRAID's user-share
// layer lists every drive that has the path (system.LOCATIONS, e.g. "cache,disk4"); it is served
// from memory when the Dynamix Cache Directories plugin covers the share.
function mm_array_copy($rel) {
  $locs = trim((string)shell_exec('getfattr --absolute-names --only-values -n system.LOCATIONS '.escapeshellarg("/mnt/user/$rel").' 2>/dev/null'));
  foreach (explode(',', $locs) as $l) if (preg_match('/^disk\d+$/', $l) && is_file("/mnt/$l/$rel")) return $l;
  if ($locs !== '') return null;                       // listed, but on no array drive: no copy there
  // No list (an older unRAID): look on each array drive.
  foreach (glob('/mnt/disk[0-9]*', GLOB_ONLYDIR) ?: [] as $d) if (is_file("$d/$rel")) return basename($d);
  return null;
}

// Compare a file left on a pool with its copy on the array, by size and modification time only
// (no file is read): same, cache (the pool's copy is newer), array (the array's is newer),
// differ (same time, different size) or gone (no copy on the array any more).
function mm_compare_one($pool, $rel) {
  $c = @stat("/mnt/$pool/$rel");
  if (!$c) return null;
  $disk = mm_array_copy($rel);
  $a = $disk ? @stat("/mnt/$disk/$rel") : false;
  if (!$a) $v = 'gone';
  elseif ($a['size'] === $c['size'] && abs($a['mtime'] - $c['mtime']) <= 1) $v = 'same';
  elseif ($c['mtime'] > $a['mtime'] + 1) $v = 'cache';
  elseif ($a['mtime'] > $c['mtime'] + 1) $v = 'array';
  else $v = 'differ';
  return ['verdict' => $v, 'disk' => $disk, 'cs' => $c['size'], 'cm' => $c['mtime'],
          'as' => $a ? $a['size'] : null, 'am' => $a ? $a['mtime'] : null, 't' => time()];
}

// The saved comparisons (history/compare.json), keyed "pool/rel". One still counts while the
// pool's copy has the size and time it had then.
function mm_compared($dir) {
  return $dir ? mm_read_json("$dir/compare.json", []) : [];
}
function mm_compare_valid($rec, $pool, $rel) {
  return $rec && @filesize("/mnt/$pool/$rel") === $rec['cs'] && @filemtime("/mnt/$pool/$rel") === $rec['cm'];
}

// Compare every "exists" leftover that has no valid comparison yet, and drop the ones that are
// no longer left. The recorder runs it after each run, and in the background when the page finds
// one missing (e.g. just after installing).
function mm_compare_leftovers($dir) {
  if (!$dir) return;
  $old = mm_compared($dir);
  $new = [];
  foreach (mm_leftovers($dir, mm_index($dir)) as $f) {
    if ($f['result'] !== 'exists') continue;
    $key = "{$f['pool']}/{$f['rel']}";
    $rec = $old[$key] ?? null;
    if (!mm_compare_valid($rec, $f['pool'], $f['rel'])) $rec = mm_compare_one($f['pool'], $f['rel']);
    if ($rec) $new[$key] = $rec;
  }
  if ($new !== $old) mm_write_json("$dir/compare.json", $new);
}

// Files the mover will never move, for shares that ARE set to move from a pool to the array
// (shareUseCache=yes): every other share is where its settings put it on purpose, and is never
// looked at. A top-level folder on a pool is a share's folder (unRAID merges every disk's and
// pool's folder of that name into /mnt/user/<name>), and the mover only empties the pool the
// share's settings name (the same rules as /usr/local/sbin/mover). Reported:
//   otherpool  the share's files sit on another pool than the one it moves from (often after
//              the share's pool was changed, or an app writing to /mnt/<pool>/... directly)
//   nopool2    the share moves to a second pool that doesn't exist, so the mover skips it
//   case       a folder named like the share apart from upper/lower case: the mover only moves
//              the folder named exactly like the share
// Only folders that hold a file count. Only pools are looked at, so no array drive wakes up.
function mm_never_moved($dir = null) {
  $moving = array_filter(mm_shares(), fn($s) => $s[0] === 'yes' && $s[1] !== '');
  if (!$moving) return [];
  $ign = $dir ? mm_ignored($dir) : [];
  $out = [];
  foreach (@parse_ini_file('/var/local/emhttp/disks.ini', true) ?: [] as $pool => $d) {
    if (($d['type'] ?? '') !== 'Cache' || !preg_match('/^[a-z0-9_-]+$/i', $pool) || !is_dir("/mnt/$pool")) continue;
    foreach (scandir("/mnt/$pool") ?: [] as $name) {
      if ($name === '' || $name[0] === '.' || !is_dir("/mnt/$pool/$name") || isset($ign["folder:$pool/$name"])) continue;
      $why = $share = null;
      if (isset($moving[$name])) {
        [, $p1, $p2] = $moving[$name];
        $share = $name;
        if ($pool === $p1) $why = ($p2 !== '' && !is_dir("/mnt/$p2")) ? 'nopool2' : null;
        elseif ($pool !== $p2) $why = 'otherpool';
      } else {
        foreach ($moving as $s => $_) if (strcasecmp($s, $name) === 0) { $why = 'case'; $share = $s; break; }
      }
      if (!$why || !mm_has_file("/mnt/$pool/$name")) continue;
      [, $p1, $p2] = $moving[$share];
      $out[] = ['pool' => $pool, 'folder' => $name, 'why' => $why, 'share' => $share, 'p1' => $p1, 'p2' => $p2];
    }
  }
  return $out;
}

// Whether a folder holds at least one file anywhere below it (stops at the first one).
function mm_has_file($path) {
  try {
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($path, FilesystemIterator::SKIP_DOTS),
      RecursiveIteratorIterator::LEAVES_ONLY, RecursiveIteratorIterator::CATCH_GET_CHILD);
    foreach ($it as $f) if ($f->isFile()) return true;
  } catch (Throwable $e) {}
  return false;
}

// The leftovers the panel shows: in-use files only once the same file was skipped 3 runs in a
// row (a single skip moves on the next run), and nothing the user chose to leave ("Leave it").
function mm_left_shown($dir, $left) {
  $ign = mm_ignored($dir);
  return array_values(array_filter($left, fn($f) =>
    ($f['result'] !== 'skipped' || ($f['streak'] ?? 0) >= 3) && !isset($ign["file:{$f['pool']}/{$f['rel']}"])));
}

// Tell unRAID's notifications about files newly left on the cache. Only what is new since the
// last notice, so the same files don't bring a notice every night.
function mm_notify_left($dir) {
  if (!$dir) return;
  $keys = array_merge(array_map(fn($f) => "{$f['result']}:{$f['pool']}/{$f['rel']}", mm_left_shown($dir, mm_leftovers($dir, mm_index($dir)))),
                      array_map(fn($n) => "folder:{$n['pool']}/{$n['folder']}", mm_never_moved($dir)));
  $old = mm_read_json("$dir/notified.json", []);
  mm_write_json("$dir/notified.json", array_values($keys));
  $fresh = array_diff($keys, $old);
  if (!$fresh || mm_settings()['notify'] !== 'yes') return;
  [$subject, $text] = mm_left_notice($fresh);
  exec('/usr/local/emhttp/webGui/scripts/notify -e '.escapeshellarg('Mover Deck').' -s '.escapeshellarg($subject)
     .' -d '.escapeshellarg($text).' -i warning -l /Settings/MoverDeckUtility > /dev/null 2>&1');
}

// The notice's subject and text for the newly left files ("exists:pool/rel", ...).
function mm_left_notice($fresh) {
  $count = ['exists' => 0, 'failed' => 0, 'skipped' => 0, 'folder' => 0];
  foreach ($fresh as $k) { $kind = strtok($k, ':'); if (isset($count[$kind])) $count[$kind]++; }
  $files = $count['exists'] + $count['failed'] + $count['skipped'];
  $parts = [];
  if ($count['exists']) $parts[] = "{$count['exists']} already on the array";
  if ($count['failed']) $parts[] = "{$count['failed']} could not be moved";
  if ($count['skipped']) $parts[] = "{$count['skipped']} in use 3 runs in a row";
  if ($count['folder']) $parts[] = $count['folder'].' '.($count['folder'] === 1 ? 'folder' : 'folders').' the mover will never move (share settings)';
  $subject = $files ? "$files ".($files === 1 ? 'file' : 'files').' left on the cache' : 'Files the mover will never move';
  return [$subject, ucfirst(implode(', ', $parts)).'. Open Mover Deck to see them.'];
}

// Where the history lives: Docker's appdata folder, read from its pool directly when the
// share is on one (so the recorder's writes don't go through the user-share layer the
// dashboard watches). Null while the array is stopped.
function mm_history_dir() {
  $docker = @parse_ini_file('/boot/config/docker.cfg') ?: [];
  $base = rtrim($docker['DOCKER_APP_CONFIG_PATH'] ?? '/mnt/user/appdata', '/');
  if (preg_match('#^/mnt/user0?/([^/]+)(/.*)?$#', $base, $m)) {
    $share = @parse_ini_file("/boot/config/shares/{$m[1]}.cfg") ?: [];
    $pool = $share['shareCachePool'] ?? '';
    if ($pool && in_array($share['shareUseCache'] ?? '', ['only', 'prefer'], true) && is_dir("/mnt/$pool/{$m[1]}")) {
      $base = "/mnt/$pool/{$m[1]}".($m[2] ?? '');
    }
  }
  // Only with the array started and appdata on a mounted disk, pool or user share. Before that (at
  // boot, while plugins install, or with the array stopped) a folder under /mnt is only in RAM, and
  // writing there could keep unRAID from mounting the shares or the pool.
  $var = @parse_ini_file('/var/local/emhttp/var.ini') ?: [];
  if (($var['mdState'] ?? '') !== 'STARTED' || !is_dir($base) || !mm_on_mount($base)) return null;
  $dir = "$base/mover.deck/history";
  return is_dir($dir) || @mkdir($dir, 0755, true) ? $dir : null;
}
// Is $path on a mounted disk, pool or user share under /mnt (not on the RAM root filesystem)?
function mm_on_mount($path) {
  $best = ''; $type = '';
  foreach (@file('/proc/mounts', FILE_IGNORE_NEW_LINES) ?: [] as $l) {
    $f = explode(' ', $l);
    if (count($f) < 3) continue;
    $mp = str_replace('\040', ' ', $f[1]);
    if ($mp !== '/' && str_starts_with(rtrim($path, '/') . '/', rtrim($mp, '/') . '/') && strlen($mp) > strlen($best)) { $best = $mp; $type = $f[2]; }
  }
  return str_starts_with($best, '/mnt/') && !in_array($type, ['rootfs', 'tmpfs', 'ramfs'], true);
}

function mm_read_json($file, $default = []) {
  $raw = @file_get_contents($file);
  if ($raw !== false && str_ends_with($file, '.gz')) $raw = @gzdecode($raw);
  $data = $raw === false || $raw === null ? null : json_decode($raw, true);
  return is_array($data) ? $data : $default;
}

function mm_write_json($file, $data) {
  $json = json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  if (str_ends_with($file, '.gz')) $json = gzencode($json, 6);
  $tmp = $file.'.'.getmypid();
  return @file_put_contents($tmp, $json) !== false && @rename($tmp, $file);
}

function mm_index($dir) {
  return $dir ? mm_read_json("$dir/index.json") : [];
}

// Save a run and its summary in the index, then drop runs older than the setting.
function mm_save_run($dir, $run) {
  if (!$dir || !mm_write_json("$dir/{$run['id']}.json.gz", $run)) return false;
  $index = array_values(array_filter(mm_index($dir), fn($r) => $r['id'] !== $run['id']));
  $summary = $run;
  unset($summary['samples'], $summary['marks'], $summary['files']);
  $index[] = $summary;
  usort($index, fn($a, $b) => $b['start'] <=> $a['start']);
  $keep = time() - mm_settings()['days'] * 86400;
  $kept = [];
  foreach ($index as $r) {
    if ($r['start'] >= $keep) $kept[] = $r;
    else @unlink("$dir/{$r['id']}.json.gz");
  }
  return mm_write_json("$dir/index.json", $kept);
}

function mm_mover_running() {
  $pid = trim((string)@file_get_contents('/var/run/mover.pid'));
  return $pid !== '' && ctype_digit($pid) && is_dir("/proc/$pid")
    && str_contains((string)@file_get_contents("/proc/$pid/cmdline"), 'mover');
}

function mm_recording() {
  $pid = trim((string)@file_get_contents(MM_STATE.'/recorder.pid'));
  return $pid !== '' && ctype_digit($pid) && is_dir("/proc/$pid")
    && str_contains((string)@file_get_contents("/proc/$pid/cmdline"), 'recorder.php');
}

function mm_start_recorder($trigger) {
  if (mm_recording()) return;
  exec('/usr/bin/php '.escapeshellarg(MM_PLUGIN.'/include/recorder.php').' --trigger '.escapeshellarg($trigger).' --wait 60 > /dev/null 2>&1 &');
}

// --- the mover's own log ---------------------------------------------------------------
// With mover logging on, it writes "mover: started", one line per file and "mover: finished"
// to the syslog (tag "move"). Each file line ends in Success or the system's error text.

function mm_log_time($stamp, $now) {
  $t = strtotime($stamp);
  if ($t && $t > $now + 86400) $t = strtotime('-1 year', $t);
  return $t ?: null;
}

function mm_log_lines() {
  $lines = [];
  exec("grep -h ' move: ' /var/log/syslog.1 /var/log/syslog 2>/dev/null", $lines);
  return $lines;
}

// [[start, end|null], ...] for the runs the log shows, oldest first.
function mm_log_runs($lines = null) {
  $now = time();
  $runs = [];
  foreach ($lines ?? mm_log_lines() as $line) {
    if (!preg_match('/^(\w{3}\s+\d+ \d\d:\d\d:\d\d) \S+ move: mover: (started|finished)/', $line, $m)) continue;
    $t = mm_log_time($m[1], $now);
    if ($m[2] === 'started') $runs[] = [$t, null];
    elseif ($runs && end($runs)[1] === null) $runs[array_key_last($runs)][1] = $t;
  }
  return $runs;
}

// The files the log shows between two times, oldest first: {t, rel, share, pool, result,
// error, disk, size}. result: moved | exists (already on the array, so left on the pool) |
// skipped (in use) | failed. disk and size are filled in by the recorder.
function mm_log_files($from, $to, $lines = null) {
  $now = time();
  $files = [];
  foreach ($lines ?? mm_log_lines() as $line) {
    if (!preg_match('/^(\w{3}\s+\d+ \d\d:\d\d:\d\d) \S+ move: (move|skip): (\/mnt\/.*)$/', $line, $m)) continue;
    $t = mm_log_time($m[1], $now);
    if ($t < $from || $t > $to) continue;
    $rest = $m[3];
    $error = '';
    if ($m[2] === 'skip') { $path = $rest; $result = 'skipped'; }
    elseif (str_ends_with($rest, ' Success')) { $path = substr($rest, 0, -8); $result = 'moved'; }
    elseif (str_ends_with($rest, ' File exists')) { $path = substr($rest, 0, -12); $result = 'exists'; }
    elseif (preg_match('/^(\/mnt\/.*?) ([A-Z][a-z]+(?: [a-z\/]+)*)$/', $rest, $e)) { $path = $e[1]; $result = 'failed'; $error = $e[2]; }
    else continue;
    if (!preg_match('#^/mnt/([^/]+)/([^/]+)/(.+)$#', $path, $p)) continue;
    $files[] = ['t' => $t, 'rel' => "{$p[2]}/{$p[3]}", 'share' => $p[2], 'pool' => $p[1],
      'result' => $result, 'error' => $error, 'disk' => null, 'size' => null];
  }
  return $files;
}

// Fill in the drive each moved file went to and its size. Unraid's user-share layer says
// which drive holds a file (system.LOCATION), so the other drives aren't searched. Files
// the recorder saw being copied already carry both.
function mm_lookup(&$files, $seen = [], $max = 5000) {
  $n = 0;
  foreach ($files as &$f) {
    if ($f['result'] !== 'moved') continue;
    $rel = preg_replace('#^[^/]+/#', '', $f['rel']);
    if (isset($seen[$rel])) { $f['disk'] = $seen[$rel]['disk']; $f['size'] = $seen[$rel]['size']; }
    if ($f['disk'] && preg_match('/^disk\d+$/', $f['disk']) && $f['size'] !== null) continue;
    $f['disk'] = $f['size'] = null;
    if (++$n > $max) continue;
    $user = "/mnt/user/{$f['rel']}";
    if (!is_file($user)) continue;                                   // gone or renamed since
    $loc = $f['disk'] ?: trim((string)shell_exec('getfattr --absolute-names --only-values -n system.LOCATION '.escapeshellarg($user).' 2>/dev/null'));
    // A file the mover moved is on an array drive. If it is on a pool now, it has been
    // written again since (a nightly backup, say): that copy says nothing about the run.
    if (!preg_match('/^disk\d+$/', $loc)) { $f['disk'] = $f['size'] = null; continue; }
    $f['disk'] = $loc;
    $f['size'] ??= (int)filesize($user);
  }
  unset($f);
}

// Totals for a run's file list and speed samples.
function mm_totals(&$run) {
  $t = ['files' => 0, 'moved' => 0, 'movedBytes' => 0, 'exists' => 0, 'skipped' => 0, 'failed' => 0, 'sized' => true, 'unsized' => 0];
  $shares = $pools = $disks = [];
  foreach ($run['files'] as $f) {
    $t['files']++;
    $t[$f['result']]++;
    $shares[$f['share']] = true;
    if (!empty($f['pool'])) $pools[$f['pool']] = true;
    if ($f['result'] !== 'moved') continue;
    if ($f['size'] === null) $t['unsized']++;
    $t['movedBytes'] += (int)$f['size'];
    if ($f['disk']) $disks[$f['disk']] = ($disks[$f['disk']] ?? 0) + (int)$f['size'];
  }
  // Sizes count as known when most moved files still have one (a few may be gone since).
  $t['sized'] = $t['moved'] > 0 ? $t['unsized'] <= $t['moved'] / 2 : true;  arsort($disks);
  $run['totals'] = $t;
  $run['shares'] = array_keys($shares);
  $run['pools'] = array_keys($pools);
  $run['disks'] = $disks;
  $writing = array_filter(array_column($run['samples'] ?? [], 1), fn($w) => $w >= 1);
  $run['peak'] = $writing ? round(max($writing), 1) : null;
  $run['avg'] = $writing ? round(array_sum($writing) / count($writing), 1) : null;
}

// --- "Leave it": what the user chose to stop hearing about ----------------------------------------
// Keys "file:pool/rel" (a file left on a pool) and "folder:pool/name" (a folder the mover will never
// move). Kept in the history folder (appdata). Nothing about the files changes.
function mm_ignored($dir) {
  return $dir ? mm_read_json("$dir/ignored.json", []) : [];
}
function mm_ignore($dir, $keys) {
  $ign = mm_ignored($dir);
  foreach ($keys as $k) if (is_string($k) && preg_match('#^(file|folder):[a-z0-9_-]+/[^\n]{1,1000}$#i', $k)) $ign[$k] = time();
  return mm_write_json("$dir/ignored.json", $ign);
}

// --- which program holds a file open --------------------------------------------------------------

// The container a process runs in, or ''. Docker processes carry "/docker/<id>" in their cgroup.
function mm_container_of($pid) {
  static $names = null;
  if (!preg_match('#/docker/([0-9a-f]{64})#', (string)@file_get_contents("/proc/$pid/cgroup"), $m)) return '';
  if ($names === null) {
    $names = [];
    foreach (explode("\n", trim((string)shell_exec("docker ps --no-trunc --format '{{.ID}} {{.Names}}' 2>/dev/null"))) as $l) {
      [$id, $name] = array_pad(explode(' ', $l, 2), 2, '');
      if ($id !== '') $names[$id] = $name;
    }
  }
  return $names[$m[1]] ?? 'a container';
}

// The programs that have a file open: ["qbittorrent-nox (container qBittorrent)", ...].
function mm_holders_of($path) {
  $who = [];
  foreach (preg_split('/\s+/', trim((string)shell_exec('fuser '.escapeshellarg($path).' 2>/dev/null'))) as $pid) {
    $pid = preg_replace('/\D/', '', $pid);
    if ($pid === '' || !is_dir("/proc/$pid")) continue;
    $box = mm_container_of($pid);
    $who[] = trim((string)@file_get_contents("/proc/$pid/comm")) . ($box ? " (container $box)" : '');
  }
  return array_values(array_unique($who));
}

// After a run: note which program held each file the mover skipped as in use (history/holders.json),
// so the panel can name it without a check of its own. About a second per file, in the background.
function mm_record_holders($dir) {
  if (!$dir) return;
  $out = [];
  foreach (array_slice(array_filter(mm_leftovers($dir, mm_index($dir)), fn($f) => $f['result'] === 'skipped'), 0, 30) as $f)
    $out["{$f['pool']}/{$f['rel']}"] = ['who' => mm_holders_of("/mnt/{$f['pool']}/{$f['rel']}"), 't' => time()];
  mm_write_json("$dir/holders.json", $out);
}

// --- fixing files left on the cache because they are also on the array ----------------------------
// Only when the option is on (fix = yes), never while the mover runs, one job at a time, and only
// for files the panel shows as "already on the array". Each file is compared again first, and its
// cache copy is deleted only once the file is known to be safe on the array:
//   remove     identical copies: both are read and must match byte for byte; then the cache copy goes
//   replace    the cache copy takes the array copy's place: copied next to it under a hidden name
//              (keeping owner, permissions and date), checked byte for byte, renamed over it in one
//              step, and only then deleted from the cache. If anything fails, nothing is changed.
//   keeparray  the array's copy is kept (you chose it, newer or not): the cache copy is deleted
// Works until $budget seconds have passed; the page asks again for the rest.
function mm_same_bytes($a, $b) {
  exec('cmp -s -- '.escapeshellarg($a).' '.escapeshellarg($b), $o, $rc);
  return $rc === 0;
}
function mm_fix($dir, $op, $keys, $budget = 20) {
  if (!$dir || !in_array($op, ['remove', 'replace', 'keeparray'], true)) return ['error' => 'Unknown action.'];
  if (mm_settings()['fix'] !== 'yes') return ['error' => 'Fixing duplicates is turned off in the options.'];
  if (mm_mover_running()) return ['error' => 'The mover is running: try again when it has finished.'];
  $lock = fopen(MM_STATE.'/fix.lock', 'c');
  if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) return ['error' => 'Another fix is still working.'];
  $shown = [];
  foreach (mm_left_shown($dir, mm_leftovers($dir, mm_index($dir))) as $f) if ($f['result'] === 'exists') $shown["{$f['pool']}/{$f['rel']}"] = $f;
  $t0 = time();
  $done = $failed = 0;
  $lines = $left = [];
  $log = mm_read_json("$dir/fixes.json", []);
  foreach (array_values(array_unique(array_filter($keys, 'is_string'))) as $i => $key) {
    if (time() - $t0 >= $budget) { $left[] = $key; continue; }
    $f = $shown[$key] ?? null;
    if (!$f) { $lines[] = "$key: not in the list any more, skipped."; continue; }
    $res = mm_fix_one($op, $f['pool'], $f['rel']);
    $lines[] = "{$f['rel']}: {$res[1]}";
    $res[0] ? $done++ : $failed++;
    $log[] = ['t' => time(), 'op' => $op, 'pool' => $f['pool'], 'rel' => $f['rel'], 'ok' => $res[0], 'msg' => $res[1]];
  }
  mm_write_json("$dir/fixes.json", array_slice($log, -500));
  mm_compare_leftovers($dir);
  return ['done' => $done, 'failed' => $failed, 'lines' => $lines, 'remaining' => $left];
}
// [ok, what happened] for one file.
function mm_fix_one($op, $pool, $rel) {
  $c = mm_compare_one($pool, $rel);
  if (!$c) return [false, 'no longer on the cache, nothing to do'];
  $cache = "/mnt/$pool/$rel";
  $arr = $c['disk'] ? "/mnt/{$c['disk']}/$rel" : null;
  if (!$arr || $c['verdict'] === 'gone') return [false, 'no copy on the array any more: the next mover run moves it'];
  if ($op === 'remove') {
    if ($c['verdict'] !== 'same') return [false, 'the two copies are no longer the same, left as is'];
    if (!mm_same_bytes($cache, $arr)) return [false, 'same size and date, but the contents differ: left as is'];
    return @unlink($cache) ? [true, "removed from $pool; the identical copy stays on {$c['disk']}"] : [false, "could not delete it from $pool"];
  }
  if ($op === 'keeparray') {
    // Any two different copies: you chose the array's, even if the cache copy is newer.
    if ($c['verdict'] === 'same') return [false, 'the copies are identical: use Remove instead'];
    return @unlink($cache) ? [true, "kept the copy on {$c['disk']}, removed the one on $pool"] : [false, "could not delete it from $pool"];
  }
  // replace
  if ($c['verdict'] === 'same') return [false, 'the copies are identical: use Remove instead'];
  if ((float)@disk_free_space("/mnt/{$c['disk']}") < $c['cs'] + 64 * 1048576) return [false, "not enough free space on {$c['disk']}"];
  $r = mm_replace_copy($cache, $arr, "/mnt/{$c['disk']}");
  if (!$r[0]) return [false, str_replace('%d', $c['disk'], $r[1])];
  return @unlink($cache) ? [true, "the newer copy replaced the one on {$c['disk']} and left $pool"] : [true, "the newer copy is now on {$c['disk']}, but the cache copy could not be deleted"];
}

// Puts $src in place of $dst (on the disk mounted at $root), verified byte for byte, or changes nothing.
// The copy is staged next to $dst, so the swap is one atomic rename on the same filesystem. Unraid's
// disk and share folders are writable by everyone (nobody:users 0777), so a root-only staging folder
// isn't possible there; instead the staging file gets an unguessable name and is created exclusively
// ("x": it fails if anything, a link included, already has that name), so nothing can be planted for
// it, and it is checked to still be that same regular file before its owner, mode and date are set.
function mm_replace_copy($src, $dst, $root) {
  $dir = realpath(dirname($dst));
  $rootReal = realpath($root);
  if ($dir === false || $rootReal === false || !str_starts_with($dir.'/', $rootReal.'/')) return [false, 'the folder on %d is not where it should be, nothing changed'];
  try { $tmp = $dir.'/.moverdeck-'.bin2hex(random_bytes(16)); }
  catch (Throwable $e) { return [false, 'could not make a staging name, nothing changed']; }
  $in = @fopen($src, 'rb');
  $out = $in ? @fopen($tmp, 'xb') : false;
  if (!$out) { if ($in) fclose($in); return [false, 'could not create the copy on %d, nothing changed']; }
  $placed = false;
  try {
    $n = stream_copy_to_stream($in, $out);
    $ino = fstat($out)['ino'];
    fclose($in); fclose($out); $in = $out = null;
    clearstatcache();
    $st = @lstat($tmp);
    if ($n !== filesize($src) || !$st || ($st['mode'] & 0170000) !== 0100000 || $st['ino'] !== $ino) return [false, 'copying to %d failed, nothing changed'];
    // the source's owner, permissions and date, as cp --preserve would
    @lchown($tmp, fileowner($src));
    @lchgrp($tmp, filegroup($src));
    @chmod($tmp, fileperms($src) & 07777);
    @touch($tmp, filemtime($src));
    if (!mm_same_bytes($src, $tmp)) return [false, 'copying to %d failed, nothing changed'];
    if (!@rename($tmp, $dst)) return [false, 'could not put the new copy in place on %d, nothing changed'];
    $placed = true;
    if (!mm_same_bytes($src, $dst)) return [false, 'the copy on %d does not match after the swap: the cache copy is kept'];
    return [true, ''];
  } finally {
    if ($in) fclose($in);
    if ($out) fclose($out);
    if (!$placed) @unlink($tmp);   // unlink never follows a link
  }
}

// --- HTTP ----------------------------------------------------------------------------------

// --- keep this plugin's appdata folder out of appdata cleanup tools ------------------------------
// Appdata cleanup plugins list appdata folders no Docker container uses, and a plugin's own folder
// looks exactly like that. When one of them is installed (now or later), this puts our folder in its
// keep list: Appdata Cleanup Plus and Appdata Cleanup NG. Called at install and by the regular
// background check, so a cleanup plugin installed later learns about our folder within minutes. It
// only ever adds our own entry (again, if it was removed): it never changes or removes anyone
// else's, writes under the tool's own lock, and leaves a list it can't read untouched.
function mm_keep_folder($dir, $label) {
  $dir = rtrim((string)$dir, '/');
  if (!preg_match('#^/mnt/([^/]+)/(.+)$#', $dir, $m) || str_contains($dir, '..')) return;
  // the share path (/mnt/user/appdata/x), the way both tools key folders that are on a pool
  $share = in_array($m[1], ['user', 'user0'], true) || preg_match('/^(disk\d+|disks|remotes|addons|rootshare)$/', $m[1]) ? $dir : "/mnt/user/$m[2]";
  $note = "Kept by the $label plugin: its data lives here";
  // Appdata Cleanup Plus: ignored-paths.json, {"/mnt/user/appdata/x": {path, ignoredAt, name,
  // sourceSummary, targetSummary}}, locked by ignored-paths.json.lock
  $acp = '/boot/config/plugins/appdata.cleanup.plus';
  if (is_file('/var/log/plugins/appdata.cleanup.plus.plg') && is_dir($acp))
    mm_keep_list("$acp/ignored-paths.json", "$acp/ignored-paths.json.lock", function ($raw) use ($share, $note) {
      $list = trim($raw) === '' ? [] : json_decode($raw, true);
      if (!is_array($list) || isset($list[$share])) return null;   // can't read it, or already kept
      $list[$share] = ['path' => $share, 'ignoredAt' => date('c'), 'name' => basename($share), 'sourceSummary' => $note, 'targetSummary' => ''];
      return json_encode($list, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
    });
  // Appdata Cleanup NG: ignore.list, one /mnt/user/... path per line, locked by ignore.lock
  $ng = '/boot/config/plugins/appdata.cleanup.ng';
  if (is_file('/var/log/plugins/appdata.cleanup.ng.plg') && is_dir($ng))
    mm_keep_list("$ng/ignore.list", "$ng/ignore.lock", function ($raw) use ($share) {
      $lines = array_values(array_filter(array_map('trim', explode("\n", str_replace("\r", '', $raw))), 'strlen'));
      if (in_array($share, array_map(fn($l) => rtrim($l, '/'), $lines), true)) return null;   // already kept
      $lines[] = $share;
      return implode("\n", $lines) . "\n";
    });
}
// Change a cleanup tool's keep list under its own lock: $change gets the file's text and returns the
// new text (or null to leave it alone), written to a temporary file and renamed into place, so the
// tool never sees it half-written.
function mm_keep_list($file, $lockFile, $change) {
  $lock = @fopen($lockFile, 'c+');
  if (!$lock) return;
  if (!flock($lock, LOCK_EX)) { fclose($lock); return; }
  try {
    $raw = is_file($file) ? @file_get_contents($file) : '';
    if ($raw === false) return;
    $new = $change($raw);
    if ($new === null) return;
    $tmp = $file . '.tmp.' . getmypid();
    if (@file_put_contents($tmp, $new) !== strlen($new)) { @unlink($tmp); return; }
    @chmod($tmp, is_file($file) ? (fileperms($file) & 0777) : 0600);
    if (!@rename($tmp, $file)) @unlink($tmp);
  } finally {
    flock($lock, LOCK_UN);
    fclose($lock);
  }
}

if (PHP_SAPI !== 'cli' && basename($_SERVER['SCRIPT_FILENAME'] ?? '') === 'history.php') {
  header('Content-Type: application/json');
  header('Cache-Control: no-store');
  $dir = mm_history_dir();

  if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    // Unraid checks csrf_token on every POST.
    $act = $_POST['action'] ?? '';
    $keys = json_decode((string)($_POST['keys'] ?? '[]'), true);
    if (!is_array($keys) || count($keys) > 5000) $keys = [];
    // "Leave it" (stop mentioning these files) and "Show them again" (forget those choices):
    // only remembers a choice in appdata, no file is touched.
    if ($act === 'leave' || $act === 'unleave') {
      $ok = $dir && ($act === 'unleave' ? mm_write_json("$dir/ignored.json", []) : mm_ignore($dir, $keys));
      echo json_encode(['ok' => (bool)$ok]);
      exit;
    }
    // Remove or replace files left on the cache because they are also on the array (see mm_fix).
    // Keys "pool/rel"; checked against what the panel shows.
    if ($act === 'fix') {
      set_time_limit(120);
      echo json_encode(mm_fix($dir, (string)($_POST['op'] ?? ''), $keys), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
      exit;
    }
    if ($act === 'record') {
      $trigger = ($_POST['trigger'] ?? '') === 'manual' ? 'manual' : 'page';
      if ($trigger === 'manual') {
        // The Move button: it reaches us at the same moment Unraid starts the mover, usually
        // a moment before the mover is running. Note the click, and start the recorder anyway:
        // it waits up to a minute for the mover. Whichever recorder ends up recording the run
        // reads the note, so the run is marked "with the Move button" either way.
        @file_put_contents(MM_STATE.'/move-click', (string)time());
        mm_start_recorder('manual');
      } elseif (mm_mover_running()) {
        mm_start_recorder('page');
      }
    }
    echo json_encode(['recording' => mm_recording() || mm_mover_running()]);
    exit;
  }

  if (isset($_GET['live'])) {
    if (!mm_mover_running()) { echo json_encode(['running' => false]); exit; }
    $start = (int)@filemtime('/var/run/mover.pid') ?: time();
    $rec = mm_recording() ? mm_read_json(MM_STATE.'/run-live.json', []) : [];
    $files = mm_log_files($start - 5, time() + 5);
    $counts = ['files' => count($files), 'moved' => 0, 'exists' => 0, 'skipped' => 0, 'failed' => 0];
    foreach ($files as $f) $counts[$f['result']]++;
    $newest = array_reverse($files);
    echo json_encode([
      'running' => true, 'start' => $start, 'recording' => mm_recording(),
      'samples' => $rec['samples'] ?? [], 'marks' => $rec['marks'] ?? [],
      // When each file finished (seconds from the start), for the files-per-second line.
      'times' => array_map(fn($f) => max(0, $f['t'] - $start), $files),
      'counts' => $counts, 'files' => $_GET['live'] === 'all' ? $newest : array_slice($newest, 0, 10),
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
  }

  if (isset($_GET['run'])) {
    $id = (string)$_GET['run'];
    if (!preg_match('/^\d{8}-\d{6}$/', $id) || !$dir || !is_file("$dir/$id.json.gz")) {
      http_response_code(404);
      echo json_encode(['error' => 'That run is no longer in the history.']);
      exit;
    }
    echo json_encode(mm_read_json("$dir/$id.json.gz"), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
  }

  // Of the last run's files left on the pool (on both cache and array, or in use), how many
  // are still there now. Only the pool is looked at, so no array drive wakes up.
  $index = mm_index($dir);
  $still = null;
  if ($index && is_file("$dir/{$index[0]['id']}.json.gz")) {
    $still = ['exists' => 0, 'skipped' => 0];
    foreach (mm_read_json("$dir/{$index[0]['id']}.json.gz")['files'] ?? [] as $f) {
      if (isset($still[$f['result']]) && is_file("/mnt/{$f['pool']}/{$f['rel']}")) $still[$f['result']]++;
    }
  }

  // What is waiting on the pools for the mover, by folder ("Media/mysqlbackup/daily"), biggest
  // first: so "new since the last run" can say what it is. Pools only (fast, nothing wakes up).
  $pending = [];
  foreach (glob('/boot/config/shares/*.cfg') ?: [] as $cfg) {
    $ini = @parse_ini_file($cfg) ?: [];
    $share = basename($cfg, '.cfg');
    $pool = $ini['shareCachePool'] ?? '';
    if (($ini['shareUseCache'] ?? '') !== 'yes' || !$pool || !is_dir("/mnt/$pool/$share")) continue;
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator("/mnt/$pool/$share", FilesystemIterator::SKIP_DOTS),
      RecursiveIteratorIterator::LEAVES_ONLY, RecursiveIteratorIterator::CATCH_GET_CHILD);
    foreach ($it as $file) {
      if (!$file->isFile()) continue;
      $parts = explode('/', substr($file->getPath(), strlen("/mnt/$pool/")));
      $key = implode('/', array_slice($parts, 0, 3));
      $pending[$key] ??= ['folder' => $key, 'files' => 0, 'bytes' => 0];
      $pending[$key]['files']++;
      $pending[$key]['bytes'] += $file->getSize();
    }
  }
  usort($pending, fn($a, $b) => $b['bytes'] <=> $a['bytes']);

  // What the runs left on the pools and is still there, with the comparison of each file that
  // is also on the array (made by the recorder: by size and date, no file read). One missing
  // (just installed, or new since the last run) is made now, in the background.
  $left = mm_leftovers($dir, $index);
  $compared = mm_compared($dir);
  $compare = false;
  foreach ($left as &$f) {
    if ($f['result'] !== 'exists') continue;
    $rec = $compared["{$f['pool']}/{$f['rel']}"] ?? null;
    if (mm_compare_valid($rec, $f['pool'], $f['rel'])) $f['cmp'] = $rec;
    else $compare = true;
  }
  unset($f);
  if ($compare && !mm_mover_running())
    exec('/usr/bin/php '.escapeshellarg(MM_PLUGIN.'/include/recorder.php').' --compare > /dev/null 2>&1 &');
  // The panel's list: in-use files only after 3 runs in a row, without the ones the user left on
  // purpose (counted, so Options can offer to show them again). In-use files carry the program
  // that held them at the end of the last run (recorded then: history/holders.json).
  $all = $left;
  $left = mm_left_shown($dir, $all);
  $ign = mm_ignored($dir);
  $onPurpose = count(array_filter($all, fn($f) => isset($ign["file:{$f['pool']}/{$f['rel']}"])))
             + count(array_filter(array_keys($ign), fn($k) => str_starts_with($k, 'folder:')));
  $holders = mm_read_json("$dir/holders.json", []);
  foreach ($left as &$f) if ($f['result'] === 'skipped') $f['who'] = $holders["{$f['pool']}/{$f['rel']}"] ?? null;
  unset($f);

  // A preview for "Look at it": one copy (side=cache or array) of a file the panel shows as already
  // on the array. Pictures as themselves; text files (.nfo, subtitles...) as plain text, first 16 KB.
  // Nothing else is served, and SVG never (it can carry script).
  if (isset($_GET['preview'])) {
    $key = (string)$_GET['preview'];
    $f = null;
    foreach ($left as $x) if ($x['result'] === 'exists' && "{$x['pool']}/{$x['rel']}" === $key) { $f = $x; break; }
    $ext = strtolower(pathinfo($f['rel'] ?? '', PATHINFO_EXTENSION));
    $img = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'gif' => 'image/gif', 'webp' => 'image/webp', 'bmp' => 'image/bmp'];
    $txt = ['nfo', 'txt', 'srt', 'sub', 'ass', 'ssa', 'vtt', 'xml', 'json', 'log', 'ini', 'cfg', 'md'];
    $path = null;
    if ($f && ($_GET['side'] ?? '') === 'cache') $path = "/mnt/{$f['pool']}/{$f['rel']}";
    elseif ($f && ($_GET['side'] ?? '') === 'array' && ($disk = mm_array_copy($f['rel']))) $path = "/mnt/$disk/{$f['rel']}";
    header('X-Content-Type-Options: nosniff');
    if (!$path || !is_file($path) || (!isset($img[$ext]) && !in_array($ext, $txt, true)) || filesize($path) > 25 * 1048576) {
      http_response_code(404);
      header('Content-Type: text/plain; charset=utf-8');
      echo 'No preview for this file.';
      exit;
    }
    if (isset($img[$ext])) { header('Content-Type: '.$img[$ext]); readfile($path); exit; }
    header('Content-Type: text/plain; charset=utf-8');
    echo (string)file_get_contents($path, false, null, 0, 16384);   // shown with textContent: never as HTML
    exit;
  }

  // "Check again now" for the in-use files: which programs hold them open right now.
  if (isset($_GET['holders'])) {
    $now = [];
    foreach (array_slice(array_filter($left, fn($f) => $f['result'] === 'skipped'), 0, 30) as $f)
      $now["{$f['pool']}/{$f['rel']}"] = ['who' => mm_holders_of("/mnt/{$f['pool']}/{$f['rel']}"), 't' => time()];
    echo json_encode($now, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
  }

  $measured = mm_read_json(MM_STATE.'/pools.json', []);
  // Folders the mover will never move, with their size from the last measure (recorder.php).
  $never = mm_never_moved($dir);
  foreach ($never as &$n) $n['bytes'] = $measured['never']["{$n['pool']}/{$n['folder']}"] ?? null;
  unset($n);
  // The shares' sizes take a few seconds to measure: when the last measure is over 5 minutes
  // old, start a new one in the background and answer with the last one now (the page asks
  // again shortly for the new numbers).
  if (($measured['t'] ?? 0) < time() - 300 && !mm_mover_running())
    exec('/usr/bin/php '.escapeshellarg(MM_PLUGIN.'/include/recorder.php').' --measure > /dev/null 2>&1 &');
  echo json_encode([
    'next' => mm_next_run(),                         // when the schedule next starts the mover
    'pools' => mm_pools(),                           // space on the pools it empties, and what stays there
    'checkSec' => $measured['check'] ?? null,        // seconds the in-use check takes per file, measured
    'measured' => $measured['t'] ?? null,            // when the shares' sizes were measured
    'pending' => array_slice($pending, 0, 5),
    'still' => $still,
    'runs' => $index,
    'left' => array_slice($left, 0, 2000),           // files the mover left on a pool, still there
    'leftTotal' => count($left),
    'comparing' => $compare,                         // a comparison is being made in the background
    'never' => $never,                               // pool folders the mover will never move (share settings)
    'onPurpose' => $onPurpose,                       // files and folders the user chose to leave ("Leave it")
    'fix' => mm_settings()['fix'],                   // show the Remove / Replace buttons
    'days' => mm_settings()['days'],
    // unRAID's mover logging (Settings > Scheduler): the file list of each run comes from it
    'logging' => ((@parse_ini_file('/boot/config/share.cfg') ?: [])['shareMoverLogging'] ?? 'no') === 'yes',
    'dir' => $dir,
    'recording' => mm_recording(),
    'live' => mm_recording() ? mm_read_json(MM_STATE.'/run-live.json', null) : null,
  ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
}
