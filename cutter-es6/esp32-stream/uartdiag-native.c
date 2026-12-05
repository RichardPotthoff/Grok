/*
 * esp32-stream: UART / pin diagnostics for the "no bytes on the wire" hunt (v78), and an alternative
 * transport on the ESP-IDF uart driver. ESP32 (classic, 3 UARTs) only. No xsID_* names are used, so no
 * entry in mc.xs.h is needed. All functions take plain numbers / typed arrays.
 */
#include "xsPlatform.h"
#include "xsmc.h"

#include "driver/uart.h"
#include "driver/gpio.h"
#include "esp_rom_gpio.h"
#include "esp_timer.h"
#include "soc/soc.h"
#include "soc/uart_reg.h"
#include "soc/gpio_reg.h"
#include "soc/gpio_sig_map.h"
#include "soc/gpio_periph.h"
#include "soc/io_mux_reg.h"
#include "soc/dport_reg.h"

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

static uint32_t *getU32(xsMachine *the, int arg, uint32_t minCount)
{
	void *data;
	xsUnsignedValue byteLength;
	xsmcGetBufferWritable(xsArg(arg), &data, &byteLength);
	if ((byteLength / 4) < minCount)
		xsRangeError("array too small");
	return data;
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
	out[9]  GPIO_FUNCn_OUT_SEL_CFG of the tx pin: signal index [8:0] (256 = plain GPIO, 198 = UART2 TXD), oen_sel bit 10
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
	uint32_t *o = getU32(the, 3, kRegCount);
	uint32_t in0 = REG_READ(GPIO_IN_REG), in1 = REG_READ(GPIO_IN1_REG);

	o[0] = REG_READ(UART_STATUS_REG(port));
	o[1] = REG_READ(UART_INT_RAW_REG(port));
	o[2] = REG_READ(UART_INT_ST_REG(port));
	o[3] = REG_READ(UART_INT_ENA_REG(port));
	o[4] = REG_READ(UART_CONF0_REG(port));
	o[5] = REG_READ(UART_CONF1_REG(port));
	o[6] = REG_READ(UART_CLKDIV_REG(port));
	o[7] = REG_READ(DPORT_PERIP_CLK_EN_REG);
	o[8] = REG_READ(DPORT_PERIP_RST_EN_REG);
	o[9] = REG_READ(GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * tx);
	o[10] = REG_READ(GPIO_PIN_MUX_REG[tx]);
	o[11] = REG_READ(GPIO_PIN_MUX_REG[rx]);
	o[12] = REG_READ(GPIO_FUNC0_IN_SEL_CFG_REG + 4 * kRxSignal[port]);
	o[13] = (tx < 32) ? ((in0 >> tx) & 1) : ((in1 >> (tx - 32)) & 1);
	o[14] = (rx < 32) ? ((in0 >> rx) & 1) : ((in1 >> (rx - 32)) & 1);
	o[15] = REG_READ(GPIO_ENABLE_REG);
	o[16] = REG_READ(GPIO_ENABLE1_REG);
	o[17] = REG_READ(UART_MEM_CONF_REG(port));
	o[18] = 0;
	o[19] = 0x55415254;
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

void xs_uartdiag_edges(xsMachine *the)
{
	int port = getPort(the, 0);
	int tx = getPin(the, 1);
	int usec = xsmcToInteger(xsArg(2));
	uint32_t *o = getU32(the, 3, 4);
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
	if ((ESP_OK == uart_get_tx_buffer_free_size(port, &room)) && (byteLength <= room)) {
		written = uart_write_bytes(port, data, byteLength);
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

void xs_uartdiag_idf_close(xsMachine *the)
{
	int port = getPort(the, 0);
	if (gInstalled[port]) {
		gInstalled[port] = 0;
		uart_driver_delete(port);
	}
}
