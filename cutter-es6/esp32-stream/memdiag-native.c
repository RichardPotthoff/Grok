/* v92: see memdiag.js */
#include "xsmc.h"
#include "xsHost.h"
#include "mc.xs.h"
#include "esp_heap_caps.h"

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
