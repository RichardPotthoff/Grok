/*
 * esp32-stream: UART / pin diagnostics for the "no bytes on the wire" hunt (v78), and an alternative
 * transport on the ESP-IDF uart driver. ESP32 (classic, 3 UARTs) only. No xsID_* names are used, so no
 * entry in mc.xs.h is needed. All functions take plain numbers / typed arrays.
 *
 * v84: xs_uartdiag_snap (all three UARTs + DPORT clock/reset + the TX/RX pads in one call) and
 * xs_uartdiag_build (what Moddable's `#if UART_NUM_MAX > 2` evaluates to against these IDF headers).
 * v85: xs_uartdiag_rxinfo (rxfifo_cnt + rx memory read / write pointers of one UART), xs_uartdiag_rxmode
 * (serial-fixed receive fix on / off) and xs_uartdiag_rxstats (counters kept by serial-fixed-native.c).
 */
#include "xsPlatform.h"
#include "xsmc.h"

#include "driver/uart.h"
#include "driver/gpio.h"
#include "esp_rom_gpio.h"
#include "esp_timer.h"
#include "soc/soc.h"
#include "soc/soc_caps.h"
#include "soc/uart_reg.h"
#include "soc/gpio_reg.h"
#include "soc/gpio_sig_map.h"
#include "soc/gpio_periph.h"
#include "soc/io_mux_reg.h"
#include "soc/dport_reg.h"
#include "soc/dport_access.h"
#include <string.h>

#define kRegCount 20

static const uint16_t kTxSignal[3] = { U0TXD_OUT_IDX, U1TXD_OUT_IDX, U2TXD_OUT_IDX };
static const uint16_t kRxSignal[3] = { U0RXD_IN_IDX, U1RXD_IN_IDX, U2RXD_IN_IDX };
static uint8_t gInstalled[3];

static int getPort(xsMachine *the, int arg)
{
	int port = xsmcToInteger(xsArg(arg));
	if ((port < 0) || (port > 2))
		xsRangeError("port");
	return port;
}

static int getPin(xsMachine *the, int arg)
{
	int pin = xsmcToInteger(xsArg(arg));
	if ((pin < 0) || (pin > 39))
		xsRangeError("pin");
	return pin;
}

/*
	Output arrays are Uint8Array (or ArrayBuffer): xsmc's buffer accessors only accept typed arrays with 1-byte
	elements, a Uint32Array throws "invalid buffer" (v78 crashed on that). 32-bit words are memcpy'd in
	native byte order (little endian), the JS side reads them through a Uint32Array over the same buffer.
*/
static uint8_t *getOut(xsMachine *the, int arg, uint32_t minWords)
{
	void *data;
	xsUnsignedValue byteLength;
	xsmcGetBufferWritable(xsArg(arg), &data, &byteLength);
	if (byteLength < (minWords * 4))
		xsRangeError("array too small");
	return data;
}

static void putWords(uint8_t *out, const uint32_t *words, uint32_t count)
{
	memcpy(out, words, count * 4);
}

/*
	out[0]  UART_STATUS    rxfifo_cnt [7:0], rxd [15], txfifo_cnt [23:16], st_utx_out [27:24] (0 = TX_IDLE), txd [31]
	out[1]  UART_INT_RAW   bit 0 RXFIFO_FULL, bit 1 TXFIFO_EMPTY, bit 8 RXFIFO_TOUT, bit 14 TX_DONE (see uart_reg.h)
	out[2]  UART_INT_ST    (raw & enabled)
	out[3]  UART_INT_ENA
	out[4]  UART_CONF0     bit 14 = loopback, bit 27 = tick_ref_always_on (clock source: 1 = APB)
	out[5]  UART_CONF1     txfifo_empty_thrhd [14:8]
	out[6]  UART_CLKDIV    integer divider [19:0], fraction [23:20] (sixteenths): baud = APB / (div + frac / 16)
	out[7]  DPORT_PERIP_CLK_EN  bit 2 UART0, bit 5 UART1, bit 23 UART2, bit 24 UART memory
	out[8]  DPORT_PERIP_RST_EN  same bits; 1 = held in reset
	out[9]  GPIO_FUNCn_OUT_SEL_CFG of the tx pin: signal index [8:0] (256 = plain GPIO, 198 = UART2 TXD), OUT_INV bit 9, OEN_SEL bit 10, OEN_INV bit 11
	out[10] IO_MUX register of the tx pin: MCU_SEL [14:12] (2 = GPIO, 4 = UART2 on pins 16 / 17), FUN_IE bit 9
	out[11] IO_MUX register of the rx pin
	out[12] GPIO_FUNCm_IN_SEL_CFG of the UART RXD signal: pad [5:0], bit 7 = through the GPIO matrix
	out[13] level of the tx pad (GPIO_IN_REG; meaningful only if the pad input is enabled)
	out[14] level of the rx pad
	out[15] GPIO_ENABLE_REG  (output enable, pads 0..31)
	out[16] GPIO_ENABLE1_REG (pads 32..39)
	out[17] UART_MEM_CONF
	out[18] reserved (0)
	out[19] magic 0x55415254
*/
void xs_uartdiag_regs(xsMachine *the)
{
	int port = getPort(the, 0);
	int tx = getPin(the, 1);
	int rx = getPin(the, 2);
	uint8_t *out = getOut(the, 3, kRegCount);
	uint32_t o[kRegCount];
	uint32_t in0 = REG_READ(GPIO_IN_REG), in1 = REG_READ(GPIO_IN1_REG);

	o[0] = REG_READ(UART_STATUS_REG(port));
	o[1] = REG_READ(UART_INT_RAW_REG(port));
	o[2] = REG_READ(UART_INT_ST_REG(port));
	o[3] = REG_READ(UART_INT_ENA_REG(port));
	o[4] = REG_READ(UART_CONF0_REG(port));
	o[5] = REG_READ(UART_CONF1_REG(port));
	o[6] = REG_READ(UART_CLKDIV_REG(port));
	o[7] = DPORT_REG_READ(DPORT_PERIP_CLK_EN_REG);		// DPORT registers: SMP-safe read
	o[8] = DPORT_REG_READ(DPORT_PERIP_RST_EN_REG);
	o[9] = REG_READ(GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * tx);
	o[10] = REG_READ(GPIO_PIN_MUX_REG[tx]);
	o[11] = REG_READ(GPIO_PIN_MUX_REG[rx]);
	o[12] = REG_READ(GPIO_FUNC0_IN_SEL_CFG_REG + 4 * kRxSignal[port]);
	o[13] = (tx < 32) ? ((in0 >> tx) & 1) : ((in1 >> (tx - 32)) & 1);
	o[14] = (rx < 32) ? ((in0 >> rx) & 1) : ((in1 >> (rx - 32)) & 1);
	o[15] = REG_READ(GPIO_ENABLE_REG);
	o[16] = REG_READ(GPIO_ENABLE1_REG);
	o[17] = REG_READ(UART_MEM_CONF_REG(port));
	o[18] = UART_FIFO_AHB_REG(port);		// the address xs_serial_write stores to (for the log)
	o[19] = 0x55415254;
	putWords(out, o, kRegCount);
}

void xs_uartdiag_txcount(xsMachine *the)
{
	int port = getPort(the, 0);
	xsmcSetInteger(xsResult, (REG_READ(UART_STATUS_REG(port)) >> 16) & 0xFF);
}

void xs_uartdiag_rxcount(xsMachine *the)
{
	int port = getPort(the, 0);
	xsmcSetInteger(xsResult, REG_READ(UART_STATUS_REG(port)) & 0xFF);
}

void xs_uartdiag_loop(xsMachine *the)
{
	int port = getPort(the, 0);
	if (xsmcToBoolean(xsArg(1)))
		REG_SET_BIT(UART_CONF0_REG(port), UART_LOOPBACK);
	else
		REG_CLR_BIT(UART_CONF0_REG(port), UART_LOOPBACK);
}

void xs_uartdiag_route(xsMachine *the)
{
	int port = getPort(the, 0);
	int tx = getPin(the, 1);
	int rx = getPin(the, 2);
	int mode = xsmcToInteger(xsArg(3));

	if (1 == mode) {
		// everything through the GPIO matrix, no IO_MUX direct connection
		esp_rom_gpio_pad_select_gpio(tx);
		gpio_set_direction(tx, GPIO_MODE_OUTPUT);
		esp_rom_gpio_connect_out_signal(tx, kTxSignal[port], false, false);

		esp_rom_gpio_pad_select_gpio(rx);
		gpio_set_direction(rx, GPIO_MODE_INPUT);
		gpio_set_pull_mode(rx, GPIO_PULLUP_ONLY);
		esp_rom_gpio_connect_in_signal(rx, kRxSignal[port], false);
	}
	else if (2 == mode) {
		if (ESP_OK != uart_set_pin(port, tx, rx, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE))
			xsUnknownError("uart_set_pin failed");
	}
}

/*
	After uart_set_pin on the IO_MUX route, IDF 6.1's gpio_hal_iomux_out() only sets MCU_SEL (the IOMUX
	function). Older IDF gpio_ll_iomux_out() also wrote oen_sel = 0 so the peripheral controlled the pad's
	output enable. The ESP32 GPIO_FUNCn_OUT_SEL_CFG field OEN_SEL (bit 10) is: 0 = peripheral OE, 1 =
	GPIO_ENABLE_REG. gpio_output_disable() (called from uart_release_pin, gpio_reset_pin, and Digital close)
	sets oen_sel = 1 and clears the ENABLE bit; a later uart_set_pin leaves both that way. With MCU_SEL=4
	(U2TXD) but oen_sel=1 and ENABLE bit 0, the pad driver is off: the UART transmits internally (FIFO and
	TXD signal toggle) and the pin stays high-Z / idle high.

	This helper: clear oen_sel and oen_inv, set GPIO_ENABLE for the TX pin (belt and suspenders: the
	struct comment also says OUT_SEL==256 uses GPIO_ENABLE). Does not change OUT_SEL or MCU_SEL, so it is
	safe after both the IO_MUX and the GPIO-matrix routes.
	out[0..3] = OUT_SEL_CFG before, ENABLE_REG before, OUT_SEL_CFG after, ENABLE_REG after (the 0..31 register).
*/
void xs_uartdiag_txoe(xsMachine *the)
{
	int tx = getPin(the, 1);
	uint8_t *out = getOut(the, 2, 4);
	uint32_t o[4];
	uint32_t cfgReg = GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * tx;
	uint32_t enReg = (tx < 32) ? GPIO_ENABLE_REG : GPIO_ENABLE1_REG;

	o[0] = REG_READ(cfgReg);
	o[1] = REG_READ(enReg);

	REG_WRITE(cfgReg, o[0] & ~(GPIO_FUNC0_OEN_SEL_M | GPIO_FUNC0_OEN_INV_SEL_M));
	if (tx < 32)
		REG_WRITE(GPIO_ENABLE_W1TS_REG, 1u << tx);
	else
		REG_WRITE(GPIO_ENABLE1_W1TS_REG, 1u << (tx - 32));
	PIN_INPUT_ENABLE(GPIO_PIN_MUX_REG[tx]);		// still let /regs read the pad level

	o[2] = REG_READ(cfgReg);
	o[3] = REG_READ(enReg);
	putWords(out, o, 4);
}

void xs_uartdiag_edges(xsMachine *the)
{
	int port = getPort(the, 0);
	int tx = getPin(the, 1);
	int usec = xsmcToInteger(xsArg(2));
	uint8_t *out = getOut(the, 3, 4);
	uint32_t o[4];
	int64_t end;
	uint32_t lastTxd, lastPad, lastRxd, edgesTxd = 0, edgesPad = 0, edgesRxd = 0, samples = 0;
	volatile uint32_t *inReg = (tx < 32) ? (volatile uint32_t *)GPIO_IN_REG : (volatile uint32_t *)GPIO_IN1_REG;
	uint32_t padBit = 1u << ((tx < 32) ? tx : (tx - 32));

	if (usec < 0) usec = 0;
	if (usec > 50000) usec = 50000;

	PIN_INPUT_ENABLE(GPIO_PIN_MUX_REG[tx]);		// let the pad level be read back while the UART drives it

	uint32_t s = REG_READ(UART_STATUS_REG(port));
	lastTxd = s >> 31;
	lastRxd = (s >> 15) & 1;
	lastPad = (*inReg & padBit) ? 1 : 0;
	end = esp_timer_get_time() + usec;
	do {
		uint32_t txd, rxd, pad;
		s = REG_READ(UART_STATUS_REG(port));
		pad = (*inReg & padBit) ? 1 : 0;
		txd = s >> 31;
		rxd = (s >> 15) & 1;
		if (txd != lastTxd) { edgesTxd++; lastTxd = txd; }
		if (pad != lastPad) { edgesPad++; lastPad = pad; }
		if (rxd != lastRxd) { edgesRxd++; lastRxd = rxd; }
		samples++;
	} while (esp_timer_get_time() < end);

	o[0] = edgesTxd;
	o[1] = edgesPad;
	o[2] = edgesRxd;
	o[3] = samples;
	putWords(out, o, 4);
}

/*
	Enable the UART bus clock and release its reset (and the shared UART FIFO memory clock / reset, and the
	memory power-down bit), the same bits uart_module_enable() sets in IDF 6.1, but unconditionally.
	pulse != 0 also pulses the port's reset (registers return to defaults, so only before opening a port).
	out[0..2] = DPORT_PERIP_CLK_EN, DPORT_PERIP_RST_EN, UART_MEM_CONF before; out[3..5] after.
*/
void xs_uartdiag_clock(xsMachine *the)
{
	static const uint32_t kClk[3] = { DPORT_UART_CLK_EN, DPORT_UART1_CLK_EN, DPORT_UART2_CLK_EN };
	static const uint32_t kRst[3] = { DPORT_UART_RST, DPORT_UART1_RST, DPORT_UART2_RST };
	int port = getPort(the, 0);
	int pulse = xsmcToInteger(xsArg(1));
	uint8_t *out = getOut(the, 2, 6);
	uint32_t o[6];

	o[0] = DPORT_REG_READ(DPORT_PERIP_CLK_EN_REG);
	o[1] = DPORT_REG_READ(DPORT_PERIP_RST_EN_REG);
	o[2] = REG_READ(UART_MEM_CONF_REG(port));

	DPORT_SET_PERI_REG_MASK(DPORT_PERIP_CLK_EN_REG, kClk[port] | DPORT_UART_MEM_CLK_EN);
	if (pulse)
		DPORT_SET_PERI_REG_MASK(DPORT_PERIP_RST_EN_REG, kRst[port]);
	DPORT_CLEAR_PERI_REG_MASK(DPORT_PERIP_RST_EN_REG, kRst[port] | DPORT_UART_MEM_RST);
	REG_CLR_BIT(UART_MEM_CONF_REG(port), 1);		// mem_pd = 0

	o[3] = DPORT_REG_READ(DPORT_PERIP_CLK_EN_REG);
	o[4] = DPORT_REG_READ(DPORT_PERIP_RST_EN_REG);
	o[5] = REG_READ(UART_MEM_CONF_REG(port));
	putWords(out, o, 6);
}

/*
	Write `count` bytes of 0x55 straight into the TX FIFO, by the AHB address (mode 0, what the IDF HAL and
	Moddable use) or the APB address (mode 1), then busy-poll UART_STATUS for usec microseconds.
	out[0] txfifo_cnt right after the write, out[1] largest txfifo_cnt seen, out[2] edges on the UART TXD
	signal, out[3] txfifo_cnt at the end, out[4] samples, out[5] rxfifo_cnt at the end.
*/
void xs_uartdiag_poke(xsMachine *the)
{
	int port = getPort(the, 0);
	int mode = xsmcToInteger(xsArg(1));
	int count = xsmcToInteger(xsArg(2));
	int usec = xsmcToInteger(xsArg(3));
	uint8_t *out = getOut(the, 4, 6);
	uint32_t o[6];
	uint32_t addr = mode ? UART_FIFO_REG(port) : UART_FIFO_AHB_REG(port);
	uint32_t s, cnt, maxCnt = 0, edges = 0, samples = 0, lastTxd;
	int64_t end;

	if (count < 0) count = 0;
	if (count > 64) count = 64;
	if (usec < 0) usec = 0;
	if (usec > 50000) usec = 50000;

	for (int i = 0; i < count; i++)
		WRITE_PERI_REG(addr, 0x55);
	s = REG_READ(UART_STATUS_REG(port));
	o[0] = (s >> 16) & 0xFF;
	lastTxd = s >> 31;
	end = esp_timer_get_time() + usec;
	do {
		s = REG_READ(UART_STATUS_REG(port));
		cnt = (s >> 16) & 0xFF;
		if (cnt > maxCnt) maxCnt = cnt;
		if ((s >> 31) != lastTxd) { edges++; lastTxd = s >> 31; }
		samples++;
	} while (esp_timer_get_time() < end);
	o[1] = maxCnt;
	o[2] = edges;
	o[3] = cnt;
	o[4] = samples;
	o[5] = s & 0xFF;
	putWords(out, o, 6);
}

/*
	v84: one compact snapshot of everything that decides "which UART got my bytes, and is it clocked".
	Per UART n = 0, 1, 2 (words 0..7 + 8n... laid out as 8 words each):
	  [8n+0] UART_STATUS      rxfifo_cnt [7:0], rxd [15], txfifo_cnt [23:16], st_utx_out [27:24], txd [31]
	  [8n+1] UART_INT_RAW
	  [8n+2] UART_INT_ENA
	  [8n+3] UART_CONF0
	  [8n+4] UART_CONF1
	  [8n+5] UART_CLKDIV
	  [8n+6] UART_MEM_CONF
	  [8n+7] UART_MEM_TX_STATUS  (tx FIFO read / write pointers)
	then
	  [24] DPORT_PERIP_CLK_EN   bit 2 UART0, bit 5 UART1, bit 23 UART2, bit 24 UART memory
	  [25] DPORT_PERIP_RST_EN   same bits; 1 = held in reset
	  [26] GPIO_FUNC<tx>_OUT_SEL_CFG   [27] IO_MUX of tx pin   [28] GPIO_FUNC<rx>_OUT_SEL_CFG   [29] IO_MUX of rx pin
	  [30] GPIO_FUNCm_IN_SEL_CFG of U2RXD   [31] GPIO_ENABLE_REG   [32] GPIO_IN_REG (pad levels)
	  [33] UART_MEM_RX_STATUS of UART2   [34] AHB FIFO address of UART2 (UART_FIFO_AHB_REG(2))
	  [35] magic 0x534e4150 'SNAP'
*/
#define kSnapWords 36
void xs_uartdiag_snap(xsMachine *the)
{
	int tx = getPin(the, 0);
	int rx = getPin(the, 1);
	uint8_t *out = getOut(the, 2, kSnapWords);
	uint32_t o[kSnapWords];

	for (int n = 0; n < 3; n++) {
		o[8 * n + 0] = REG_READ(UART_STATUS_REG(n));
		o[8 * n + 1] = REG_READ(UART_INT_RAW_REG(n));
		o[8 * n + 2] = REG_READ(UART_INT_ENA_REG(n));
		o[8 * n + 3] = REG_READ(UART_CONF0_REG(n));
		o[8 * n + 4] = REG_READ(UART_CONF1_REG(n));
		o[8 * n + 5] = REG_READ(UART_CLKDIV_REG(n));
		o[8 * n + 6] = REG_READ(UART_MEM_CONF_REG(n));
		o[8 * n + 7] = REG_READ(UART_MEM_TX_STATUS_REG(n));
	}
	o[24] = DPORT_REG_READ(DPORT_PERIP_CLK_EN_REG);
	o[25] = DPORT_REG_READ(DPORT_PERIP_RST_EN_REG);
	o[26] = REG_READ(GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * tx);
	o[27] = REG_READ(GPIO_PIN_MUX_REG[tx]);
	o[28] = REG_READ(GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * rx);
	o[29] = REG_READ(GPIO_PIN_MUX_REG[rx]);
	o[30] = REG_READ(GPIO_FUNC0_IN_SEL_CFG_REG + 4 * kRxSignal[2]);
	o[31] = REG_READ(GPIO_ENABLE_REG);
	o[32] = REG_READ(GPIO_IN_REG);
	o[33] = REG_READ(UART_MEM_RX_STATUS_REG(2));
	o[34] = UART_FIFO_AHB_REG(2);
	o[35] = 0x534e4150;
	putWords(out, o, kSnapWords);
}

/*
	What Moddable's modules/embedded/io/serial/esp32/serial.c sees when it is compiled against these IDF
	headers. Its test is `#if UART_NUM_MAX > 2` to pick UART2. In IDF 6.1 UART_NUM_MAX is an enum constant
	(hal/uart_types.h), not a macro, so the preprocessor reads it as 0 and the UART2 branch is skipped:
	serial.c then maps every non-zero port to UART1.
	result bit 0   = (UART_NUM_MAX > 2) as the PREPROCESSOR sees it (1 = stock serial.c would pick UART2)
	result [15:8]  = UART_NUM_MAX as a C enum value (3 on the ESP32)
	result [23:16] = SOC_UART_HP_NUM (3 on the ESP32)
*/
void xs_uartdiag_build(xsMachine *the)
{
	int r = 0;
#if UART_NUM_MAX > 2
	r |= 1;
#endif
	r |= ((int)UART_NUM_MAX & 0xff) << 8;
	r |= (SOC_UART_HP_NUM & 0xff) << 16;
	xsmcSetInteger(xsResult, r);
}

/* serial-fixed-native.c */
extern int gSerialFixRxMode;
extern uint32_t gSerialFixRxStale;

/*
	v85: what the receive side of one UART looks like, in one 30-bit integer:
	[7:0] UART_STATUS.rxfifo_cnt   [18:8] UART_MEM_RX_STATUS.rd_addr   [29:19] UART_MEM_RX_STATUS.wr_addr
*/
void xs_uartdiag_rxinfo(xsMachine *the)
{
	int port = getPort(the, 0);
	uint32_t status = REG_READ(UART_STATUS_REG(port));
	uint32_t mem = REG_READ(UART_MEM_RX_STATUS_REG(port));
	uint32_t rd = (mem >> 2) & 0x7ff, wr = (mem >> 13) & 0x7ff;
	xsmcSetInteger(xsResult, (int)((status & 0xff) | (rd << 8) | (wr << 19)));
}

/* v87: UART_CONF1 (rxfifo_full_thrhd [6:0], txfifo_empty_thrhd [14:8], rx_tout_thrhd [30:24], rx_tout_en [31]): the receive
   thresholds that decide when Moddable's onReadable fires (serial.c never sets them) */
void xs_uartdiag_rxconf(xsMachine *the)
{
	int port = getPort(the, 0);
	xsmcSetInteger(xsResult, (int)REG_READ(UART_CONF1_REG(port)));
}

/* UartDiag.rxMode(n): 1 = serial-fixed treats equal pointers + counter < 128 as empty (default), 0 = stock; returns the previous mode.
   rxMode() without argument only returns it. */
void xs_uartdiag_rxmode(xsMachine *the)
{
	int previous = gSerialFixRxMode;
	if (xsmcArgc > 0)
		gSerialFixRxMode = xsmcToInteger(xsArg(0)) ? 1 : 0;
	xsmcSetInteger(xsResult, previous);
}

/* out[0] = reads where equal pointers + counter in 1..127 was seen (stock would have said 128), out[1] = mode */
void xs_uartdiag_rxstats(xsMachine *the)
{
	uint8_t *out = getOut(the, 0, 2);
	uint32_t o[2];
	o[0] = gSerialFixRxStale;
	o[1] = (uint32_t)gSerialFixRxMode;
	putWords(out, o, 2);
}

void xs_uartdiag_idf_open(xsMachine *the)
{
	int port = getPort(the, 0);
	int tx = xsmcToInteger(xsArg(1));
	int rx = xsmcToInteger(xsArg(2));
	int baud = xsmcToInteger(xsArg(3));
	uart_config_t cfg = {0};
	esp_err_t err;

	if (uart_is_driver_installed(port) || gInstalled[port])
		xsmcSetInteger(xsResult, ESP_ERR_INVALID_STATE);
	else {
		cfg.baud_rate = baud;
		cfg.data_bits = UART_DATA_8_BITS;
		cfg.parity = UART_PARITY_DISABLE;
		cfg.stop_bits = UART_STOP_BITS_1;
		cfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
		cfg.rx_flow_ctrl_thresh = 120;
		err = uart_driver_install(port, 512, 1024, 0, NULL, 0);
		if (ESP_OK == err) {
			err = uart_param_config(port, &cfg);
			if (ESP_OK == err)
				err = uart_set_pin(port, tx, rx, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
			if (ESP_OK == err)
				gInstalled[port] = 1;
			else
				uart_driver_delete(port);
		}
		xsmcSetInteger(xsResult, err);
	}
}

void xs_uartdiag_idf_write(xsMachine *the)
{
	int port = getPort(the, 0);
	void *data;
	xsUnsignedValue byteLength;
	size_t room = 0;
	int written = 0;

	xsmcGetBufferReadable(xsArg(1), &data, &byteLength);
	if (!gInstalled[port])
		xsUnknownError("not open");
	/* Non-blocking partial write: copy only what fits in the TX ring (never throw
	 * "output full"; return 0 when the ring is full). Do not use uart_tx_chars —
	 * that API is only for a driver with no TX ring. uart_write_bytes of at most
	 * `room` bytes does not block. The ISR only frees space, so room cannot shrink
	 * between the query and the copy. */
	if ((ESP_OK == uart_get_tx_buffer_free_size(port, &room)) && (room > 0) && (byteLength > 0)) {
		size_t n = byteLength;
		if (n > room)
			n = room;
		written = uart_write_bytes(port, data, n);
		if (written < 0)
			written = 0;
	}
	xsmcSetInteger(xsResult, written);
}

void xs_uartdiag_idf_read(xsMachine *the)
{
	int port = getPort(the, 0);
	void *data;
	xsUnsignedValue byteLength;
	size_t buffered = 0;
	int got = 0;

	xsmcGetBufferWritable(xsArg(1), &data, &byteLength);
	if (!gInstalled[port])
		xsUnknownError("not open");
	if ((ESP_OK == uart_get_buffered_data_len(port, &buffered)) && buffered) {
		if (buffered > byteLength)
			buffered = byteLength;
		got = uart_read_bytes(port, data, buffered, 0);
		if (got < 0)
			got = 0;
	}
	xsmcSetInteger(xsResult, got);
}

void xs_uartdiag_idf_rxcount(xsMachine *the)
{
	int port = getPort(the, 0);
	size_t buffered = 0;
	if (!gInstalled[port]) {
		xsmcSetInteger(xsResult, -1);
		return;
	}
	if (ESP_OK == uart_get_buffered_data_len(port, &buffered))
		xsmcSetInteger(xsResult, (int)buffered);
	else
		xsmcSetInteger(xsResult, -1);
}

void xs_uartdiag_idf_close(xsMachine *the)
{
	int port = getPort(the, 0);
	if (gInstalled[port]) {
		gInstalled[port] = 0;
		uart_driver_delete(port);
	}
}
