/*
 * Desktop host for esp32-stream (Linux, `mcconfig -p x-cli-lin`): clones the preloaded XS machine exactly
 * like a device does (same manifest, same preload, same creation sizes), runs the "main" module, then runs
 * the glib main loop (Timer, embedded:io/serial on a pty, sockets) until main calls platformExit(code).
 * A write to a flash-frozen preloaded object fails here the same way it does
 * on the ESP32 (TypeError: not extensible or not writable). Based on examples/js/repl/mac/repl.c.
 */
#include "xsAll.h"
#include "mc.xs.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <glib.h>

static GMainLoop *gLoop;

/* v92: malloc accounting for memdiag (host/memdiag-lin.js). glibc's __libc_* are the real allocators;
   sizes are malloc_usable_size(). Counters are atomic (glib may allocate on other threads). */
#include <malloc.h>
extern void *__libc_malloc(size_t);
extern void *__libc_calloc(size_t, size_t);
extern void *__libc_realloc(void *, size_t);
extern void __libc_free(void *);
static long gHeapInUse = 0, gHeapPeak = 0;
static void heapAdd(long n)
{
	long cur = __atomic_add_fetch(&gHeapInUse, n, __ATOMIC_RELAXED);
	long peak = __atomic_load_n(&gHeapPeak, __ATOMIC_RELAXED);
	while (cur > peak && !__atomic_compare_exchange_n(&gHeapPeak, &peak, cur, 0, __ATOMIC_RELAXED, __ATOMIC_RELAXED))
		;
}
void *malloc(size_t n) { void *p = __libc_malloc(n); if (p) heapAdd((long)malloc_usable_size(p)); return p; }
void *calloc(size_t a, size_t b) { void *p = __libc_calloc(a, b); if (p) heapAdd((long)malloc_usable_size(p)); return p; }
void free(void *p) { if (p) heapAdd(-(long)malloc_usable_size(p)); __libc_free(p); }
void *realloc(void *p, size_t n)
{
	long old = p ? (long)malloc_usable_size(p) : 0;
	void *q = __libc_realloc(p, n);
	if (q) heapAdd((long)malloc_usable_size(q) - old);
	else if (!n && p) heapAdd(-old);
	return q;
}
static long gWindowBase = -1;
void xs_memdiag_info(xsMachine* the)
{
	xsResult = xsNewObject();
	xsSet(xsResult, xsID_free, xsInteger(-1));
	xsSet(xsResult, xsID_largest, xsInteger(-1));
	xsSet(xsResult, xsID_minFree, xsInteger(-1));
	xsSet(xsResult, xsID_inUse, xsInteger((int)__atomic_load_n(&gHeapInUse, __ATOMIC_RELAXED)));
	xsSet(xsResult, xsID_peak, xsInteger((int)__atomic_load_n(&gHeapPeak, __ATOMIC_RELAXED)));
}
void xs_memdiag_window_start(xsMachine* the)
{
	gWindowBase = __atomic_load_n(&gHeapInUse, __ATOMIC_RELAXED);
	__atomic_store_n(&gHeapPeak, gWindowBase, __ATOMIC_RELAXED);
}
void xs_memdiag_window_stop(xsMachine* the)
{
	long peak = __atomic_load_n(&gHeapPeak, __ATOMIC_RELAXED);
	xsResult = xsInteger(gWindowBase < 0 ? -1 : (int)(peak - gWindowBase));
	gWindowBase = -1;
}
/* v94: JS MemDiag.parserPeak(): the largest parser arena (parser->total: its chunks, the scan buffer and the
   symbol table) of any compile since the last call, then resets it. XS tracks it in instrument / debug builds. */
void xs_memdiag_parser_peak(xsMachine* the)
{
#ifdef mxInstrument
	xsResult = xsInteger((int)the->peakParserSize);
	the->peakParserSize = 0;
#else
	xsResult = xsInteger(-1);
#endif
}
/* v94: JS MemDiag.xs(): what the XS heaps hold from the system heap (they grow, they never give memory back):
   {chunkUsed, chunkHeld, slotUsed, slotHeld} in bytes; "used" includes garbage not yet collected */
void xs_memdiag_xs(xsMachine* the)
{
	xsResult = xsNewObject();
	xsSet(xsResult, xsID_chunkUsed, xsInteger((int)the->currentChunksSize));
	xsSet(xsResult, xsID_chunkHeld, xsInteger((int)the->maximumChunksSize));
	xsSet(xsResult, xsID_slotUsed, xsInteger((int)(the->currentHeapCount * sizeof(txSlot))));
	xsSet(xsResult, xsID_slotHeld, xsInteger((int)(the->maximumHeapCount * sizeof(txSlot))));
}
/* v94: JS MemDiag.stack(): the native stack low-water mark. The host has no fixed task stack: -1. */
void xs_memdiag_stack(xsMachine* the)
{
	xsResult = xsInteger(-1);
}
static int gExitCode = 0;

/* JS: hostEnv(name) from host/config-lin.js: getenv(name) or undefined */
void xs_host_getenv(xsMachine* the)
{
	char *v = getenv(xsToString(xsArg(0)));
	if (v) xsResult = xsString(v);
}

/* JS: platformExit(code) from host/exit-lin.js: stop the main loop, exit with code */
void xs_host_exit(xsMachine* the)
{
	gExitCode = xsToInteger(xsArg(0));
	fflush(stdout);
	if (gLoop) g_main_loop_quit(gLoop);
	else exit(gExitCode);
}

/* v94: JS MemDiag.restart(): the device's esp_restart() for the "compile with a fresh heap" path. Here: re-exec this
   program with the same arguments and environment (every inherited fd closed, so the HTTP port and the pty are
   free again), minus ESP32_STREAM_simFree: the simulated low heap is gone after a restart, like on the board. */
#include <unistd.h>
#include <fcntl.h>
static char **gArgv;
void xs_memdiag_restart(xsMachine* the)
{
	int fd;
	fprintf(stderr, "host: restart (exec %s)\n", gArgv[0]);
	fflush(stdout); fflush(stderr);
	for (fd = 3; fd < 1024; fd++) fcntl(fd, F_SETFD, FD_CLOEXEC);
	unsetenv("ESP32_STREAM_simFree");
	execv("/proc/self/exe", gArgv);
	fprintf(stderr, "host: restart failed\n");
	exit(1);
}

void fxAbort(xsMachine* the, int status)
{
	exit(status);
}

int main(int argc, char* argv[])
{
	static txMachine root;
	int error = 0;
	txMachine* machine = &root;
	txPreparation* preparation = xsPreparation();
	gArgv = argv;

	memset(machine, 0, sizeof(txMachine));
	machine->preparation = preparation;
	machine->keyArray = preparation->keys;
	machine->keyCount = (txID)preparation->keyCount + (txID)preparation->creation.initialKeyCount;
	machine->keyIndex = (txID)preparation->keyCount;
	machine->nameModulo = preparation->nameModulo;
	machine->nameTable = preparation->names;
	machine->symbolModulo = preparation->symbolModulo;
	machine->symbolTable = preparation->symbols;
	machine->stack = &preparation->stack[0];
	machine->stackBottom = &preparation->stack[0];
	machine->stackTop = &preparation->stack[preparation->stackCount];
	machine->firstHeap = &preparation->heap[0];
	machine->freeHeap = &preparation->heap[preparation->heapCount - 1];
	machine->aliasCount = (txID)preparation->aliasCount;

	machine = fxCloneMachine(&preparation->creation, machine, "esp32-stream", NULL);
#ifdef mxInstrument
	fxDescribeInstrumentation(machine, 0, NULL, NULL);
#endif
	xsBeginHost(machine);
	{
#ifdef mxInstrument
		fxSampleInstrumentation(the, 0, NULL);
#endif
		xsTry {
			xsResult = xsAwaitImport("main", XS_IMPORT_NAMESPACE);
		}
		xsCatch {
			fprintf(stderr, "### %s\n", xsToString(xsException));
			error = 1;
		}
	}
	xsEndHost(the);
	if (!error) {
		/* timers, serial and sockets of the lin platform are glib sources on the default context */
		gLoop = g_main_loop_new(NULL, FALSE);
		g_main_loop_run(gLoop);
		g_main_loop_unref(gLoop);
		gLoop = NULL;
		error = gExitCode;
	}
	xsDeleteMachine(machine);
	return error;
}

/* Host stand-in for the flash resources of the ESP32 build (mcrez): `Resource` names are files in the directory
   named by ESP32_STREAM_appdata (host/run-host.sh sets it to appdata/); each is read once and kept (never freed). */
#define HOST_RES_MAX 8
static struct { char name[64]; void *data; size_t size; } gRes[HOST_RES_MAX];
static int gResCount = 0;

const void *mcGetResource(xsMachine* the, char* path, size_t* size)
{
	const char *dir = getenv("ESP32_STREAM_appdata");
	int i;
	if (size) *size = 0;
	if (!dir || !path || strchr(path, '/') || (strlen(path) >= sizeof(gRes[0].name)))
		return NULL;
	for (i = 0; i < gResCount; i++)
		if (!strcmp(gRes[i].name, path)) {
			if (size) *size = gRes[i].size;
			return gRes[i].data;
		}
	if (gResCount == HOST_RES_MAX)
		return NULL;
	{
		char full[512];
		FILE *f;
		long n;
		void *data;
		snprintf(full, sizeof(full), "%s/%s", dir, path);
		f = fopen(full, "rb");
		if (!f) return NULL;
		fseek(f, 0, SEEK_END);
		n = ftell(f);
		fseek(f, 0, SEEK_SET);
		data = malloc(n > 0 ? n : 1);
		if (!data || (n < 0) || (fread(data, 1, n, f) != (size_t)n)) {
			fclose(f);
			free(data);
			return NULL;
		}
		fclose(f);
		strcpy(gRes[gResCount].name, path);
		gRes[gResCount].data = data;
		gRes[gResCount].size = (size_t)n;
		gResCount++;
		if (size) *size = (size_t)n;
		return data;
	}
}

const char *mcGetResourceName(xsMachine* the, int i)
{
	return NULL;
}

int mcGetResourceCount(void)
{
	return 0;
}
