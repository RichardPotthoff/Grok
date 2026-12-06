/* Linux host build: there is no ESP32 UART; driver=moddablefix is only meaningful on the device. */
export default class SerialFixed {
  constructor() { throw new Error("driver=moddablefix needs the ESP32 build"); }
}
