<?php
/* Mover Deck: its display options, in a small file on the flash drive that is
 * written only when an option is changed.
 *
 *   GET                       -> the options as JSON
 *   POST menu=yes|no main=... -> save them (Unraid checks csrf_token on every POST)
 *
 *   menu  show the Mover tab in the menu bar (the dashboard is also under Settings → Utilities)
 *   main  add a Mover Deck button beside the Move button on the Main page
 *   days  how many days of mover runs the history keeps (3, 7, 9, 14 or 30; 9 by default)
 *   notify  an unRAID notification when a run leaves files on the cache (yes by default)
 *   fix   show the buttons that remove or replace files left on the cache because they are also
 *         on the array ("Left on the cache"); no by default, so Mover Deck only reports
 *
 * MoverDeck.page (its Cond line) and MoverDeckButton.page read the file directly.
 */

header('Content-Type: application/json');
header('Cache-Control: no-store');

const SETTINGS = '/boot/config/plugins/mover.deck/settings.cfg';
const DEFAULTS = ['menu' => 'yes', 'main' => 'no', 'days' => '9', 'notify' => 'yes', 'fix' => 'no'];
const DAYS = ['3', '7', '9', '14', '30'];

$settings = array_merge(DEFAULTS, array_intersect_key(@parse_ini_file(SETTINGS) ?: [], DEFAULTS));

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
  foreach (DEFAULTS as $key => $default) {
    if (!isset($_POST[$key])) continue;
    if ($key === 'days') $settings[$key] = in_array($_POST[$key], DAYS, true) ? $_POST[$key] : DEFAULTS['days'];
    else $settings[$key] = $_POST[$key] === 'yes' ? 'yes' : 'no';
  }
  $ini = '';
  foreach ($settings as $key => $value) $ini .= "$key=\"$value\"\n";
  @mkdir(dirname(SETTINGS), 0755, true);
  $tmp = SETTINGS.'.'.getmypid();
  if (@file_put_contents($tmp, $ini) === false || !@rename($tmp, SETTINGS)) {
    @unlink($tmp);
    http_response_code(500);
    echo json_encode(['error' => 'Could not save the options to the flash drive.']);
    exit;
  }
}

echo json_encode($settings);
