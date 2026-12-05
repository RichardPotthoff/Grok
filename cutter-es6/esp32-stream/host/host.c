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

const void *mcGetResource(xsMachine* the, char* path, size_t* size)
{
	if (size) *size = 0;
	return NULL;
}

const char *mcGetResourceName(xsMachine* the, int i)
{
	return NULL;
}

int mcGetResourceCount(void)
{
	return 0;
}
