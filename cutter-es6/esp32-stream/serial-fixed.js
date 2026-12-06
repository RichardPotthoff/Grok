/*
 * Copyright (c) 2019-2026  Moddable Tech, Inc.
 *
 *   This file is part of the Moddable SDK Runtime.
 *
 *   The Moddable SDK Runtime is free software: you can redistribute it and/or modify
 *   it under the terms of the GNU Lesser General Public License as published by
 *   the Free Software Foundation, either version 3 of the License, or
 *   (at your option) any later version.
 *
 *   The Moddable SDK Runtime is distributed in the hope that it will be useful,
 *   but WITHOUT ANY WARRANTY; without even the implied warranty of
 *   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *   GNU Lesser General Public License for more details.
 *
 *   You should have received a copy of the GNU Lesser General Public License
 *   along with the Moddable SDK Runtime.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

/* v84: local copy of Moddable's serial.js bound to serial-fixed-native.c (see there) */
class SerialFixed extends Native("xs_serialfix_destructor") {
	constructor(dictionary) { super(); native("xs_serialfix_constructor").call(this, dictionary); }
	close() { return native("xs_serialfix_close").call(this); }

	read() { return native("xs_serialfix_read").call(this); }
	write() { return native("xs_serialfix_write").call(this); }

	get format() { return native("xs_serialfix_get_format").call(this); }
	set format(value) { native("xs_serialfix_set_format").call(this, value); }

	static {
		this.prototype[Symbol.dispose] = this.prototype.close;
	}
}

export default SerialFixed;
