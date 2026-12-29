/* v118f-c: plain-C core of the native G-code helper (see gcode-native-core.c). */
#ifndef GCODE_NATIVE_CORE_H
#define GCODE_NATIVE_CORE_H

#define GC_MAXLINE 192

enum { GC_WIDTH = 1, GC_DW = 2, GC_HL = 4, GC_DHL = 8, GC_DZ = 16, GC_Z = 32, GC_SPEED = 64 };

typedef struct {
	/* printer (resolved like printerDefaults + the "|| fallback" in gcodeLines) */
	double seg, tol, flow, filament, travelSpeed, speed, defWidth, layer;
	double nominalSpeed, nominalWidth, maxSpeed;
	/* pose [x, y, heading] and running state */
	double px, py, pth;
	double s, e, z;
	double wq, fw; int hasWq;
	double lastF; int hasLastF;
	double prevZ; int hasPrevZ;
	double lx, ly, lz;
	/* current arc */
	int isTravel;
	double wMid, dw, hlMid, dhl, dz, zAbs, fAbs, zStart;
	int hasZAbs, hasFAbs;
	double n, ds, dda, i;
} GC;

void gcInit(GC *g, double seg, double tol, double flow, double filament, double travelSpeed, double speed,
	double width, double nozzle, double layer, double nominalSpeed, double nominalWidth, double maxSpeed);
void gcArc(GC *g, double s, double da, int flags, double width, double dw, double hl, double dhl, double dz, double zAbs, double fAbs);
int gcArcDone(const GC *g);
int gcLine(GC *g, char *out);
int gcFmt3(char *out, double x);

#endif
