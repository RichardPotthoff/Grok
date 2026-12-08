/* v92: see memdiag.js */
#include "xsAll.h"
#include "xsmc.h"
#include "xsHost.h"
#include "mc.xs.h"
#include "esp_heap_caps.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static size_t gWindowFree = 0;
static int gWindowOn = 0;

void xs_memdiag_info(xsMachine *the)
{
	xsmcVars(1);
	xsmcSetNewObject(xsResult);
	xsmcSetInteger(xsVar(0), (int)heap_caps_get_free_size(MALLOC_CAP_8BIT));
	xsmcSet(xsResult, xsID_free, xsVar(0));
	xsmcSetInteger(xsVar(0), (int)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
	xsmcSet(xsResult, xsID_largest, xsVar(0));
	xsmcSetInteger(xsVar(0), (int)heap_caps_get_minimum_free_size(MALLOC_CAP_8BIT));
	xsmcSet(xsResult, xsID_minFree, xsVar(0));
}

void xs_memdiag_window_start(xsMachine *the)
{
	if (gWindowOn) heap_caps_monitor_local_minimum_free_size_stop();
	gWindowFree = heap_caps_get_free_size(MALLOC_CAP_8BIT);
	gWindowOn = (ESP_OK == heap_caps_monitor_local_minimum_free_size_start());
}

void xs_memdiag_window_stop(xsMachine *the)
{
	size_t low;
	if (!gWindowOn) { xsmcSetInteger(xsResult, -1); return; }
	low = heap_caps_get_minimum_free_size(MALLOC_CAP_8BIT);   /* the local minimum while monitoring */
	heap_caps_monitor_local_minimum_free_size_stop();
	gWindowOn = 0;
	xsmcSetInteger(xsResult, (int)(gWindowFree > low ? gWindowFree - low : 0));
}

/* v94: the largest parser arena of any runtime compile since the last call (XS keeps it in -i / -d builds), then 0 */
void xs_memdiag_parser_peak(xsMachine *the)
{
#ifdef mxInstrument
	xsmcSetInteger(xsResult, (int)the->peakParserSize);
	the->peakParserSize = 0;
#else
	xsmcSetInteger(xsResult, -1);
#endif
}

/* v94: the main task's native stack low-water mark in bytes (ESP-IDF counts stack in bytes), lowest since boot */
void xs_memdiag_stack(xsMachine *the)
{
	xsmcSetInteger(xsResult, (int)uxTaskGetStackHighWaterMark(NULL));
}

/* v94: what the XS heaps hold from the system heap (they grow and never give memory back), bytes */
void xs_memdiag_xs(xsMachine *the)
{
	xsmcVars(1);
	xsmcSetNewObject(xsResult);
	xsmcSetInteger(xsVar(0), (int)the->currentChunksSize);
	xsmcSet(xsResult, xsID_chunkUsed, xsVar(0));
	xsmcSetInteger(xsVar(0), (int)the->maximumChunksSize);
	xsmcSet(xsResult, xsID_chunkHeld, xsVar(0));
	xsmcSetInteger(xsVar(0), (int)(the->currentHeapCount * sizeof(txSlot)));
	xsmcSet(xsResult, xsID_slotUsed, xsVar(0));
	xsmcSetInteger(xsVar(0), (int)(the->maximumHeapCount * sizeof(txSlot)));
	xsmcSet(xsResult, xsID_slotHeld, xsVar(0));
}

/* v94: restart the board (POST /job "compile with a fresh heap": the job waits in flash, see main.js) */
void xs_memdiag_restart(xsMachine *the)
{
	esp_restart();
}
