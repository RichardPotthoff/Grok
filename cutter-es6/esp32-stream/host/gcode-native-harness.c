/*
 * v118f-c: host harness for the plain-C G-code core (../gcode-native-core.c).
 *   gcc -std=c99 -O2 -ffp-contract=off -I.. -o gcode-native-harness gcode-native-harness.c ../gcode-native-core.c -lm
 *   ./gcode-native-harness dump.arcs header.txt footer.txt > out.gcode
 * dump.arcs: first line "P seg tol flow filament travel speed width nozzle layer nominalSpeed nominalWidth maxSpeed",
 * then one line per arc "A s da flags width dw hl dhl dz z speed"; numbers are 64-bit hex patterns (exact doubles).
 * header.txt / footer.txt are startText(p) / endText(p) with their trailing newline.
 * --marks: print a line "" after each arc (also empty ones), so a test can feed the lines arc by arc
 * through a stand-in of the native class and exercise the JS glue paths in gcodeLines / gcodeRing.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include "gcode-native-core.h"

static double hexd(const char *s)
{
	uint64_t u = strtoull(s, NULL, 16);
	double d;
	memcpy(&d, &u, 8);
	return d;
}

static void copyFile(const char *path)
{
	FILE *f = fopen(path, "rb");
	char buf[4096];
	size_t n;
	if (!f) { fprintf(stderr, "cannot open %s\n", path); exit(2); }
	while ((n = fread(buf, 1, sizeof(buf), f)) > 0) fwrite(buf, 1, n, stdout);
	fclose(f);
}

int main(int argc, char **argv)
{
	int marks = 0;
	if (argc == 5 && !strcmp(argv[1], "--marks")) { marks = 1; argv++; argc--; }
	if (argc != 4) { fprintf(stderr, "usage: %s [--marks] dump.arcs header footer\n", argv[0]); return 2; }
	FILE *f = fopen(argv[1], "r");
	if (!f) { fprintf(stderr, "cannot open %s\n", argv[1]); return 2; }
	char line[1024];
	GC g;
	if (!fgets(line, sizeof(line), f) || line[0] != 'P') { fprintf(stderr, "missing P line\n"); return 2; }
	double p[12];
	char *tok = strtok(line + 1, " \n");
	for (int i = 0; i < 12; i++) { if (!tok) { fprintf(stderr, "short P line\n"); return 2; } p[i] = hexd(tok); tok = strtok(NULL, " \n"); }
	gcInit(&g, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11]);
	copyFile(argv[2]);
	char out[GC_MAXLINE * 2];
	while (fgets(line, sizeof(line), f)) {
		if (line[0] != 'A') continue;
		double a[10];
		int flags = 0;
		tok = strtok(line + 1, " \n");
		for (int i = 0; i < 10; i++) {
			if (!tok) { fprintf(stderr, "short A line\n"); return 2; }
			if (i == 2) flags = atoi(tok); else a[i] = hexd(tok);
			tok = strtok(NULL, " \n");
		}
		gcArc(&g, a[0], a[1], flags, a[3], a[4], a[5], a[6], a[7], a[8], a[9]);
		int k;
		while ((k = gcLine(&g, out)) > 0) { fwrite(out, 1, (size_t)k, stdout); fputc('\n', stdout); }
		if (marks) { fputc(0x1e, stdout); fputc('\n', stdout); }
	}
	fclose(f);
	copyFile(argv[3]);
	return 0;
}
