/*
 * ESP32 only: a second IDF Wi-Fi event handler that captures the disconnect
 * reason code (wifi_event_sta_disconnected_t.reason). Implemented in
 * wifidiag-native.c. The Linux host build maps this module name to
 * host/wifidiag-stub.js (native = false).
 *
 * take(out): out is a Uint8Array of at least 196 bytes (1 + 16*3 little-endian
 * uint32 words). word 0 is the count; each event is kind, reason, tMs
 * (esp_timer_get_time()/1000). kind 1 = associated (STA_CONNECTED), 2 =
 * disconnect, 3 = gotIP. After take() the ring is empty.
 */
export default class WifiDiag {
  /** register the IDF event handlers (idempotent; call after `new WiFi()`) */
  static install() @ "xs_wifidiag_install";
  /** copy pending events into out (Uint8Array) and clear the ring */
  static take(out) @ "xs_wifidiag_take";
  /** esp_log_level_set("wifi", level); 0 = none, 3 = INFO (the wifi:state lines). Off unless asked. */
  static setLog(level) @ "xs_wifidiag_setlog";
}
WifiDiag.native = true;
WifiDiag.BUF_WORDS = 1 + 16 * 3;
