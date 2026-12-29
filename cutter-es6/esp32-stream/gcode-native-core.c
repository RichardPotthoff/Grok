/*
 * v118f-c: plain-C core of the native G-code helper (no XS dependency, so host gcc can compile and test it;
 * gcode-native-native.c is the thin XS glue). It reproduces the inner loop of gcodeLines() in es6/gcode.js
 * (and of sampler() in es6-cb/gcode-bytes.js, which the ESP32 streams through gcodeRing):
 * arc subdivision, stepPose, extrusion, speed rule, the v107k skipped-travel rule, Z / E / F words and
 * fmt(n) = (Math.round(n * 1000) / 1000).toFixed(3).
 *
 * One arc is started with gcArc(); gcLine() then produces its G1 lines one at a time (a line is at most
 * GC_MAXLINE bytes, without the newline), so the caller decides when to pause (ring full, time slice).
 *
 * Floating point: every expression is written in the same order as the JS source, and the file must be
 * compiled without FMA contraction (-ffp-contract=off) so a*b+c is not fused. Then the only possible
 * differences from JS are libm sin/cos/sqrt, which on the ESP32 are the same newlib functions XS calls.
 */
#include <math.h>
#include <string.h>
#include "gcode-native-core.h"

#define GC_PI 3.14159265358979323846

/* JS Math.round: nearest integer, ties toward +Infinity (C round() rounds ties away from zero). */
/* Math.round as Moddable XS implements it (fx_Math_round: floor(x + 0.5) outside (-0.5, 0.5)), so the
   ESP32 C path rounds exactly like the ESP32 JS path, including the rare x + 0.5 == 1 edge. */
static double gcRound(double x)
{
	if (isfinite(x) && (-4503599627370495.0 < x) && (x < 4503599627370495.0)) {
		if ((x < -0.5) || (0.5 <= x))
			x = floor(x + 0.5);
		else if (x < 0)
			x = -0.0;
		else if (x > 0)
			x = 0.0;
	}
	return x;
}

static int gcSamePoint(double x1, double y1, double z1, double x2, double y2, double z2)
{
	return gcRound(x1 * 1000) == gcRound(x2 * 1000) && gcRound(y1 * 1000) == gcRound(y2 * 1000) && gcRound(z1 * 1000) == gcRound(z2 * 1000);
}

static void gcStepPose(GC *g, double s, double ang)
{
	double th = g->pth;
	if (fabs(ang) < 1e-12) {
		g->px += s * cos(th);
		g->py += s * sin(th);
		return;
	}
	double half = ang / 2;
	double chord = (s * sin(half)) / half;
	double mid = th + half;
	g->px += chord * cos(mid);
	g->py += chord * sin(mid);
	g->pth += ang;
}

static double gcSpeedFor(const GC *g, double width)
{
	double v0 = g->nominalSpeed;
	if (!(v0 > 0) || !(width > 0)) return g->speed;
	double w0 = g->nominalWidth > 0 ? g->nominalWidth : width;
	double v = (v0 * w0) / width;
	if (g->maxSpeed > 0 && v > g->maxSpeed) v = g->maxSpeed;
	return v * 60;
}

static double gcMeanProduct(double a0, double a1, double b0, double b1)
{
	return (a0 * b0 + a1 * b1) / 3 + (a0 * b1 + a1 * b0) / 6;
}

/* append the decimal digits of a non-negative integer-valued double (exact integer arithmetic below 1e15) */
static int gcDigits(char *out, int n, double a)
{
	char tmp[24];
	int k = 0;
	if (a < 9007199254740992.0) {
		unsigned long long u = (unsigned long long)a;
		if (u == 0) tmp[k++] = '0';
		while (u > 0 && k < 24) { tmp[k++] = (char)('0' + (int)(u % 10)); u /= 10; }
	} else {
		while (a >= 1 && k < 24) {
			double q = floor(a / 10);
			int d = (int)(a - q * 10);
			if (d < 0) d = 0;
			if (d > 9) d = 9;
			tmp[k++] = (char)('0' + d);
			a = q;
		}
	}
	while (k > 0) out[n++] = tmp[--k];
	return n;
}

/* fmt(x): returns the length written at out */
int gcFmt3(char *out, double x)
{
	double v = gcRound(x * 1000);
	int n = 0;
	if (isnan(v)) { memcpy(out, "NaN", 3); return 3; }
	if (isinf(v)) { if (v < 0) { memcpy(out, "-Infinity", 9); return 9; } memcpy(out, "Infinity", 8); return 8; }
	if (v >= 1e21 || v <= -1e21) {   /* Number.prototype.toFixed switches to ToString (exponent) at 1e21 */
		/* not produced by a print; write the JS exponent form d.ddde+NN approximately via %g is not identical; fall back to digits anyway */
	}
	double a = v;
	if (v < 0) { out[n++] = '-'; a = -v; }
	/* a is an integer (or a subnormal the old XS Math.round left unchanged: then it is < 1 and prints 0.000) */
	if (!(a >= 1)) a = 0;
	double lo = fmod(a, 1000);
	double ip = (a - lo) / 1000;
	n = gcDigits(out, n, ip);
	out[n++] = '.';
	int l = (int)lo;
	out[n++] = (char)('0' + (l / 100) % 10);
	out[n++] = (char)('0' + (l / 10) % 10);
	out[n++] = (char)('0' + l % 10);
	return n;
}

static int gcInt(char *out, int n, double v)
{
	if (isnan(v)) { memcpy(out + n, "NaN", 3); return n + 3; }
	if (v < 0) { out[n++] = '-'; v = -v; }
	return gcDigits(out, n, v);
}

void gcInit(GC *g, double seg, double tol, double flow, double filament, double travelSpeed, double speed,
	double width, double nozzle, double layer, double nominalSpeed, double nominalWidth, double maxSpeed)
{
	memset(g, 0, sizeof(*g));
	g->seg = seg ? seg : 1;                 /* p.seg || 1 */
	g->tol = tol ? tol : 0.05;
	g->flow = flow ? flow : 1;
	double d = filament ? filament : 1.75;  /* p.filament || 1.75 */
	g->filament = GC_PI * (d / 2) * (d / 2); /* FILAMENT_AREA: Math.PI * (d / 2) ** 2 */
	g->travelSpeed = travelSpeed;
	g->speed = speed;
	g->defWidth = width ? width : nozzle;   /* p.width || p.nozzle */
	g->layer = layer ? layer : 0.2;         /* p.layer || 0.2 */
	g->nominalSpeed = nominalSpeed;
	g->nominalWidth = nominalWidth;
	g->maxSpeed = maxSpeed;
	g->px = 0; g->py = 0; g->pth = 0;
	g->lx = 0; g->ly = 0; g->lz = 0;
	g->z = 0; g->e = 0; g->s = 0;
	g->hasWq = 0; g->hasLastF = 0; g->hasPrevZ = 0;
	g->n = 0; g->i = 0;
}

void gcArc(GC *g, double s, double da, int flags, double width, double dw, double hl, double dhl, double dz, double zAbs, double fAbs)
{
	double len = fabs(s);
	int isTravel = len < 1e-9 || ((flags & GC_WIDTH) && width == 0);
	g->isTravel = isTravel;
	g->wMid = (flags & GC_WIDTH) ? width : g->defWidth;
	g->dw = (flags & GC_DW) ? dw : 0;
	g->hlMid = (flags & GC_HL) ? hl : g->layer;
	g->dhl = (flags & GC_DHL) ? dhl : 0;
	g->dz = (flags & GC_DZ) ? dz : 0;
	g->hasZAbs = (flags & GC_Z) ? 1 : 0;
	g->zAbs = zAbs;
	g->hasFAbs = (flags & GC_SPEED) ? 1 : 0;
	g->fAbs = fAbs;
	g->zStart = g->z;
	double n = 1;
	if (!isTravel && fabs(da) > 1e-9 && len > 1e-9) {
		double nLen = ceil(len / g->seg - 1e-9); if (nLen < 1) nLen = 1;
		double r = fabs(s / da);
		double maxAlpha = GC_PI / 8;
		if (r > 1e-6) {
			double m = 2 * sqrt(fmax(0, 2 * g->tol / r));
			maxAlpha = m < GC_PI / 8 ? m : GC_PI / 8;
		}
		double nAng = ceil(fabs(da) / maxAlpha); if (nAng < 1) nAng = 1;
		n = nLen > nAng ? nLen : nAng;
	}
	g->n = n;
	g->ds = s / n;
	g->dda = da / n;
	g->i = 0;
}

int gcArcDone(const GC *g)
{
	return g->i >= g->n;
}

/* Produce the next written G1 line of the current arc. Returns its length, or 0 when the arc is done. */
int gcLine(GC *g, char *out)
{
	double n = g->n;
	while (g->i < n) {
		double i = g->i;
		g->i = i + 1;
		double t0 = i / n;
		double t = (i + 1) / n;
		double w0 = g->wMid + (t0 - 0.5) * g->dw;
		double width = g->wMid + (t - 0.5) * g->dw;
		double h0 = fmax(0, g->hlMid + (t0 - 0.5) * g->dhl);
		double hl = fmax(0, g->hlMid + (t - 0.5) * g->dhl);
		gcStepPose(g, g->ds, g->dda);
		g->s += fabs(g->ds);
		if (!g->isTravel) g->e += (fabs(g->ds) * gcMeanProduct(w0, width, h0, hl) * g->flow) / g->filament;
		double z = g->hasZAbs ? g->zAbs : g->zStart + g->dz * t;
		g->z = z;
		double f;
		if (g->isTravel) {
			f = g->travelSpeed;
			g->hasWq = 0;
		} else if (g->hasFAbs) {
			f = g->fAbs;
		} else {
			if (!g->hasWq || fabs(width - g->wq) > 0.005) {
				g->wq = width;
				g->hasWq = 1;
				g->fw = gcSpeedFor(g, width);
			}
			f = g->fw;
		}
		double px = g->px, py = g->py;
		if (g->isTravel && gcSamePoint(px, py, z, g->lx, g->ly, g->lz)) continue;
		g->lx = px; g->ly = py; g->lz = z;
		int k = 0;
		memcpy(out, "G1 X", 4); k = 4;
		k += gcFmt3(out + k, px);
		out[k++] = ' '; out[k++] = 'Y';
		k += gcFmt3(out + k, py);
		if (!g->hasPrevZ || fabs(z - g->prevZ) > 1e-4) {
			out[k++] = ' '; out[k++] = 'Z';
			k += gcFmt3(out + k, z);
			g->prevZ = z;
			g->hasPrevZ = 1;
		}
		if (!g->isTravel) {
			out[k++] = ' '; out[k++] = 'E';
			k += gcFmt3(out + k, g->e);
		}
		double fr = gcRound(f ? f : g->speed);   /* Math.round(f || p.speed) */
		if (!g->hasLastF || fr != g->lastF) {
			out[k++] = ' '; out[k++] = 'F';
			k = gcInt(out, k, fr);
			g->lastF = fr;
			g->hasLastF = 1;
		}
		return k;
	}
	return 0;
}
