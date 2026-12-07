/*
 * esp32-stream: a second IDF Wi-Fi event handler that records STA_CONNECTED,
 * STA_DISCONNECTED (with wifi_event_sta_disconnected_t.reason) and GOT_IP.
 * Moddable's embedded:network/interface/wifi (wifi-esp32.c) only delivers
 * onChanged("connection"|"address") and does not pass the reason code; the
 * older wifi module's onNotify("disconnect", reason) is only 0 or -1 (password
 * rejected). This handler is additive: esp_event_handler_register allows more
 * than one callback, and we never unregister Moddable's.
 *
 * No xsID_* names, so no entry in mc.xs.h is needed. take() writes a Uint8Array
 * of little-endian 32-bit words (same buffer rule as uartdiag-native.c).
 */
#include "xsPlatform.h"
#include "xsmc.h"

#include "esp_event.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"
#include <string.h>

#define kKindAssociated 1
#define kKindDisconnect 2
#define kKindGotIP      3
#define kCap 16

typedef struct {
	uint32_t kind;
	uint32_t reason;
	uint32_t tMs;
} WifiDiagEv;

static WifiDiagEv sEv[kCap];
static uint8_t sHead, sCount;
static uint8_t sInstalled;
static portMUX_TYPE sLock = portMUX_INITIALIZER_UNLOCKED;

static void pushEv(uint32_t kind, uint32_t reason)
{
	WifiDiagEv ev;
	ev.kind = kind;
	ev.reason = reason;
	ev.tMs = (uint32_t)(esp_timer_get_time() / 1000);
	portENTER_CRITICAL(&sLock);
	if (sCount == kCap) {
		sHead = (uint8_t)((sHead + 1) % kCap);
		sCount--;
	}
	sEv[(sHead + sCount) % kCap] = ev;
	sCount++;
	portEXIT_CRITICAL(&sLock);
}

static void onWifiEvent(void *arg, esp_event_base_t base, int32_t id, void *data)
{
	(void)arg;
	(void)base;
	if (id == WIFI_EVENT_STA_CONNECTED)
		pushEv(kKindAssociated, 0);
	else if (id == WIFI_EVENT_STA_DISCONNECTED) {
		uint32_t reason = 0;
		if (data)
			reason = ((wifi_event_sta_disconnected_t *)data)->reason;
		pushEv(kKindDisconnect, reason);
	}
}

static void onIPEvent(void *arg, esp_event_base_t base, int32_t id, void *data)
{
	(void)arg;
	(void)base;
	(void)data;
	if (id == IP_EVENT_STA_GOT_IP)
		pushEv(kKindGotIP, 0);
}

void xs_wifidiag_install(xsMachine *the)
{
	(void)the;
	if (sInstalled)
		return;
	/* The default event loop already exists once Moddable's WiFi constructor has run. */
	esp_err_t e1 = esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, onWifiEvent, NULL);
	esp_err_t e2 = esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, onIPEvent, NULL);
	if (e1 == ESP_OK && e2 == ESP_OK)
		sInstalled = 1;
}

void xs_wifidiag_take(xsMachine *the)
{
	void *data;
	xsUnsignedValue byteLength;
	uint32_t words[1 + kCap * 3];
	uint8_t n, i, idx;
	xsmcGetBufferWritable(xsArg(0), &data, &byteLength);
	if (byteLength < sizeof(words))
		xsRangeError("array too small");
	portENTER_CRITICAL(&sLock);
	n = sCount;
	for (i = 0; i < n; i++) {
		idx = (uint8_t)((sHead + i) % kCap);
		words[1 + i * 3] = sEv[idx].kind;
		words[2 + i * 3] = sEv[idx].reason;
		words[3 + i * 3] = sEv[idx].tMs;
	}
	sHead = 0;
	sCount = 0;
	portEXIT_CRITICAL(&sLock);
	words[0] = n;
	memset(words + 1 + n * 3, 0, (sizeof(words) - (1 + n * 3) * 4));
	memcpy(data, words, sizeof(words));
}

void xs_wifidiag_setlog(xsMachine *the)
{
	int level = xsmcToInteger(xsArg(0));
	if (level < 0)
		level = 0;
	if (level > 5)
		level = 5;
	esp_log_level_set("wifi", (esp_log_level_t)level);
}
