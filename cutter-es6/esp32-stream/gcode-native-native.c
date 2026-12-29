/*
 * v118f-c: XS glue for the native G-code helper (ESP32 only; see gcode-native.js and gcode-native-core.c).
 * Thin: argument conversion, one malloc'd GC state per instance, and string / byte output.
 * No xsID_* names are used, so nothing is needed in mc.xs.h.
 *
 *   new GcodeNative()
 *   n.begin(seg, tol, flow, filament, travel, speed, width, nozzle, layer, nominalSpeed, nominalWidth, maxSpeed)
 *   n.arc(s, da, flags, width, dw, hl, dhl, dz, z, speed)
 *   n.next()            -> next G1 line of the arc as a string (no newline), or undefined when the arc is done
 *   n.nextBytes(u8)     -> length of the next G1 line written at the start of the Uint8Array u8, 0 when done
 *   n.z()               -> current nozzle Z (progress display)
 */
#include "xsAll.h"
#include "xsmc.h"
#include "xsHost.h"
#include "gcode-native-core.h"

static GC *gcThis(xsMachine *the)
{
	GC *g = (GC *)xsmcGetHostData(xsThis);
	if (!g) xsUnknownError("GcodeNative: no state");
	return g;
}

void xs_gcoden_destructor(void *data)
{
	if (data) c_free(data);
}

void xs_gcoden_constructor(xsMachine *the)
{
	GC *g = (GC *)c_malloc(sizeof(GC));
	if (!g) xsUnknownError("GcodeNative: out of memory");
	memset(g, 0, sizeof(GC));
	xsmcSetHostData(xsThis, g);
}

static double gcArg(xsMachine *the, int i)
{
	return (xsmcArgc > i) ? xsmcToNumber(xsArg(i)) : 0;
}

void xs_gcoden_begin(xsMachine *the)
{
	GC *g = gcThis(the);
	gcInit(g, gcArg(the, 0), gcArg(the, 1), gcArg(the, 2), gcArg(the, 3), gcArg(the, 4), gcArg(the, 5),
		gcArg(the, 6), gcArg(the, 7), gcArg(the, 8), gcArg(the, 9), gcArg(the, 10), gcArg(the, 11));
}

void xs_gcoden_arc(xsMachine *the)
{
	GC *g = gcThis(the);
	int flags = (xsmcArgc > 2) ? xsmcToInteger(xsArg(2)) : 0;
	gcArc(g, gcArg(the, 0), gcArg(the, 1), flags, gcArg(the, 3), gcArg(the, 4), gcArg(the, 5),
		gcArg(the, 6), gcArg(the, 7), gcArg(the, 8), gcArg(the, 9));
}

void xs_gcoden_next(xsMachine *the)
{
	GC *g = gcThis(the);
	char out[GC_MAXLINE];
	int k = gcLine(g, out);
	if (k <= 0) return;   /* undefined: arc done */
	xsmcSetStringBuffer(xsResult, out, k);
}

void xs_gcoden_next_bytes(xsMachine *the)
{
	GC *g = gcThis(the);
	void *data;
	xsUnsignedValue byteLength;
	char out[GC_MAXLINE];
	int k;
	if (xsmcArgc < 1) xsUnknownError("GcodeNative.nextBytes: Uint8Array expected");
	xsmcGetBufferWritable(xsArg(0), &data, &byteLength);
	k = gcLine(g, out);
	if (k > 0) {
		if ((xsUnsignedValue)k > byteLength) xsRangeError("GcodeNative.nextBytes: buffer too small");
		memcpy(data, out, (size_t)k);
	}
	xsmcSetInteger(xsResult, k);
}

void xs_gcoden_z(xsMachine *the)
{
	GC *g = gcThis(the);
	xsmcSetNumber(xsResult, g->z);
}

/* compiled as part of the XS glue so the manifest lists one .c file */
#include "gcode-native-core.c"
