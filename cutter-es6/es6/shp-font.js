/**
 * v108n: ISO 3098 Type B lettering (Norm Stroke, CC0 1.0) as 2D text for previews and dimensions. App only:
 * drawing_anyui_main.js registers it as load("font"); it is not in the ESP32 flash.
 *
 * The glyphs come from font/NormStroke.svg of https://github.com/octycs/norm-stroke ("Norm Stroke",
 * CC0 1.0 public domain, a derivative of Wikimedia Commons File:ISO3098.svg). They are stored below in a
 * compact, human-readable bulge format, one line per glyph:
 *
 *     char advance subpath | subpath | ...
 *     B 16 3,0;3,18;8,18,A-1;8,10,A-1;8,0;3,0 | 3,10;8,10
 *
 *   - char: the character itself (the space glyph is a line that starts with a space: "  12").
 *     Lines starting with "//" are comments.
 *   - advance: how far the pen moves to the right after the glyph (proportional spacing).
 *   - subpaths are separated by "|"; each subpath is one pen-down stroke (the pen lifts between them).
 *   - vertices "x,y" of a subpath are separated by ";".
 *   - "x,y,Abulge" puts an arc on the segment that LEAVES this vertex and ends at the next vertex;
 *     a vertex without ",A..." starts a straight line.
 *   - bulge = tan(sweep / 4), where sweep is the signed arc angle: 0 = straight, +1 / -1 = half circle
 *     counter-clockwise / clockwise, +0.414 / -0.414 = quarter circle CCW / CW (A0.414 = tan(22.5°)).
 *     Each arc becomes exactly one seg(length, sweep) (blocks.js Arc); nothing is split into small lines.
 *
 * Grid: coordinates are NormStroke's SVG units / 40, with the baseline moved to y = 0. So baseline = 0,
 * x-height = 12, cap height = 18, descenders go down to -6. One unit = height / 18, where height is the
 * cap height in mm given to text().
 *
 * Accents: text is normalized with normalize("NFD"), so "ñ" becomes "n" + U+0303 (combining tilde),
 * "ü" → "u" + diaeresis, "é" → "e" + acute, "ç" → "c" + cedilla, and so on. The combining marks at the
 * end of the table (advance 0) are centred over the base letter's ink and placed above its top (cedilla
 * and ogonek below it). An accented i / j loses its dot. This draws all accented Latin letters without
 * storing the 139 precomposed glyphs. "≠" is kept as its own glyph (NFD would split it into "=" + overlay).
 */
import { Arc, Seq, Scale, placeat } from "./blocks.js";

export const NORM_STROKE = `
// ASCII
  12
! 6 3,0;3,1 | 3,6;3,18
" 12 3,14;4,18 | 8,14;9,18
# 18 6,0;6,18 | 12,0;12,18 | 3,12;15,12 | 3,6;15,6
$ 14 11,15,A0.099;6,16,A0.772;4.53,10.38;9.47,7.62,A-0.772;8,2,A-0.098;3,3 | 7,0;7,18
% 22 3,0;19,18 | 3,15,A-1;9,15,A-1;3,15 | 13,3,A-1;19,3,A-1;13,3
& 18 13,0;4.47,13.39,A-1.864;9.47,13.29;3.53,4.71,A0.85;7.8,0.6;15,6
' 7 3,14;4,18
( 8 5,-2,A-0.182;5,20
) 8 3,20,A-0.182;3,-2
* 14 3,6;11,6 | 9,2.54;5,9.46 | 5,2.54;9,9.46
+ 14 3,6;11,6 | 7,2;7,10
, 7 3,-4;4,0
- 14 3,6;11,6
. 6 3,0;3,1
/ 14 3,0;11,18
0 14 4.75,1.4,A-0.231;4.75,16.6,A-0.625;9.25,16.6,A-0.231;9.25,1.4,A-0.625;4.75,1.4
1 10 3,14;7,18;7,0
2 14 3,15;3.54,16,A-1.017;10.4,11.89;3,0;11,0
3 14 3,18;7,18,A-1;7,10;5,10;7,10,A-0.414;11,6;11,4,A-0.414;7,0;3,0
4 16 7,18;3,4;13,4 | 10,8;10,0
5 14 11,18;3,18;3,10;7,10,A-0.414;11,6;11,4,A-0.414;7,0;3,0
6 14 3,10;7,10,A-0.414;11,6;11,4,A-1;3,4;3,10,A-0.333;9,18
7 14 3,18;11,18;7,0 | 7,10;11,10
8 14 3,6,A-1;11,6;11,4,A-1;3,4;3,6 | 7,10,A-1;7,18,A-1;7,10
9 14 11,8;7,8,A-0.414;3,12;3,14,A-1;11,14;11,8,A-0.333;5,0
: 6 3,1;3,2 | 3,9;3,10
; 7 3,-4;4,0 | 4,7;4,8
< 14 11,3;3,6;11,9
= 14 3,3;11,3 | 3,9;11,9
> 14 3,3;11,6;3,9
? 14 3,17,A-0.099;8,18,A-0.673;10.09,12.85;7.61,10.43,A0.203;7,9;7,6 | 7,1;7,0
@ 22 10,-6,A-0.414;3,1;3,10,A-1;19,10;19,2.5,A-1;14,2.5;14,12;11,12,A0.414;8,9;8,3,A1;14,3
A 18 3,0;9,18;15,0 | 5,5;13,5
B 16 3,0;3,18;8,18,A-1;8,10,A-1;8,0;3,0 | 3,10;8,10
C 14 11,0;7,0,A-0.414;3,4;3,14,A-0.414;7,18;11,18
D 16 3,0;3,18;9,18,A-0.414;13,14;13,4,A-0.414;9,0;3,0
E 14 11,0;3,0;3,18;11,18 | 3,10;9,10
F 14 3,0;3,18;11,18 | 3,10;11,10
G 16 10,10;13,10;13,0;7,0,A-0.414;3,4;3,14,A-0.414;7,18;13,18
H 16 3,0;3,18 | 13,0;13,18 | 3,10;13,10
I 6 3,0;3,18
J 12 3,0;5,0,A0.414;9,4;9,18
K 16 3,0;3,18 | 13,18;3,6.98 | 13,0;7,10.74
L 14 3,18;3,0;11,0
M 18 3,0;3,18;9,8;15,18;15,0
N 16 3,0;3,18;13,0;13,18
O 16 3,13,A-1;13,13;13,5,A-1;3,5;3,13
P 16 3,0;3,18;8,18,A-1;8,8;3,8
Q 18 3,13,A-1;13,13;13,5,A-1;3,5;3,13 | 11,4;15,0
R 16 3,0;3,18;8,18,A-1;8,8;3,8 | 13,0;9,8
S 16 12,17,A0.099;7,18,A0.788;5.18,10.44;10.82,7.56,A-0.788;9,0,A-0.162;3,2
T 16 3,18;13,18 | 8,18;8,0
U 16 3,18;3,5,A1;13,5;13,18
V 18 3,18;9,0;15,18
W 22 3,18;7,0;11,12;15,0;19,18
X 18 3,0;15,18 | 3,18;15,0
Y 18 3,18;9,9.31;15,18 | 9,0;9,10
Z 16 3,18;13,18;3,0;13,0
[ 8 5,-2;3,-2;3,20;5,20
\\ 14 3,18;11,0
] 8 3,-2;5,-2;5,20;3,20
_ 28 3,-6;25,-6
a 14 4,12;8,12,A-0.414;11,9;11,0;6,0,A-1;6,6;11,6
b 14 3,18;3,0;8,0,A0.414;11,3;11,9,A0.414;8,12;3,12
c 12 9,0;6,0,A-0.414;3,3;3,9,A-0.414;6,12;9,12
d 14 11,18;11,0;6,0,A-0.414;3,3;3,9,A-0.414;6,12;11,12
e 14 11,0;6,0,A-0.414;3,3;3,8,A-1;11,8;11,6;3,6
f 12 5,0;5,15,A-0.414;8,18;9,18 | 3,12;9,12
g 14 11,0;6,0,A-0.414;3,3;3,9,A-0.414;6,12;11,12;11,-3,A-0.414;8,-6;4,-6
h 14 3,0;3,18 | 3,12;8,12,A-0.414;11,9;11,0
i 6 3,0;3,12 | 3,17;3,18
j 10 3,-6;4,-6,A0.414;7,-3;7,12 | 7,17;7,18
k 14 3,18;3,0 | 3,6;11,12 | 11,0;6.8,7.98
l 8 3,18;3,2,A0.414;5,0
m 18 3,0;3,12;12,12,A-0.414;15,9;15,0 | 9,0;9,12
n 14 3,0;3,12;8,12,A-0.414;11,9;11,0
o 14 3,8,A-1;11,8;11,4,A-1;3,4;3,8
p 14 3,-6;3,12;8,12,A-0.414;11,9;11,3,A-0.414;8,0;3,0
q 14 11,0;6,0,A-0.414;3,3;3,9,A-0.414;6,12;11,12;11,-6
r 12 3,0;3,12;9,12;9,10
s 14 10,11,A0.11;5.5,12,A0.797;4.41,7.25;9.59,4.75,A-0.797;8.5,0,A-0.09;3,1
t 12 5,0;5,18 | 3,12;9,12
u 14 3,12;3,3,A0.414;6,0;11,0;11,12
v 14 3,12;7,0;11,12
w 18 3,12;6,0;9,8;12,0;15,12
x 14 3,0;11,12 | 3,12;11,0
y 14 11,12;5,-6;3,-6 | 3,12;6.86,0
z 14 3,12;11,12;3,0;11,0
{ 10 7,-2,A-0.414;5,0;5,7,A0.414;3,9,A0.414;5,11;5,18,A-0.414;7,20
} 10 3,-2,A0.414;5,0;5,7,A-0.414;7,9,A-0.414;5,11;5,18,A0.414;3,20
~ 14 3,5;3.8,5.6,A-0.333;6.2,5.6;7.8,4.4,A0.333;10.2,4.4;11,5
// added in the same style (not in NormStroke.svg): caret, grave accent, vertical bar, degree sign
^ 12 3,14;6,18;9,14
\` 7 3,18;4,14
| 6 3,-2;3,20
° 10 3,16,A-1;7,16,A-1;3,16
// Latin specials (not built from base + accent)
¢ 14 11,0;6,0,A-0.414;3,3;3,9,A-0.414;6,12;11,12 | 8,-3;8,15
£ 18 15,3,A-0.414;12,0;3,0,A0.414;6,3;6,14,A-1;14,14 | 3,9;10,9
¥ 18 3,18;8.2,10.2 | 9.8,10.2;15,18 | 9,0;9,9 | 3,5;15,5 | 3,10;8,10 | 10,10;15,10
© 22 11,2,A-1;11,18,A-1;11,2 | 13,6;10,6,A-0.414;8,8;8,12,A-0.414;10,14;13,14
« 16 7,1;3,6;7,11 | 13,1;9,6;13,11
® 22 11,2,A-1;11,18,A-1;11,2 | 9,6;9,14;11,14,A-1;11,10;9,10 | 13,6;11,10
± 14 3,0;11,0 | 3,8;11,8 | 7,4;7,12
º 14 3,3;11,3 | 3,14,A-1;11,14;11,12,A-1;3,12;3,14
» 16 3,1;7,6;3,11 | 9,1;13,6;9,11
Æ 22 3,0;9,18;19,18 | 13,18;13,0;19,0 | 5,5;13,5 | 13,10;18,10
Ð 19 6,0;6,18;12,18,A-0.414;16,14;16,4,A-0.414;12,0;6,0 | 3,9;9,9
× 14 3,2;11,10 | 3,10;11,2
Ø 20 5,13,A-1;15,13;15,5,A-1;5,5;5,13 | 3,1;17,17
ß 16 3,0;3,15,A-0.414;6,18;10,18,A-0.414;13,15;13,14,A-0.414;10,11,A-0.414;13,8;13,3,A-0.414;10,0
æ 18 4,12;6,12,A-0.414;9,9;9,0;6,0,A-1;6,6;15,6;15,9,A1;9,9;9,3,A0.414;12,0;15,0
ð 18 11,18;11,0;6,0,A-0.414;3,3;3,9,A-0.414;6,12;11,12 | 11,23;11,18 | 7,18;15,18
÷ 14 3,6;11,6 | 7,1;7,2 | 7,10;7,11
ø 18 5,8,A-1;13,8;13,4,A-1;5,4;5,8 | 3,0;15,12
þ 14 3,-6;3,17 | 3,12;8,12,A-0.414;11,9;11,3,A-0.414;8,0;3,0
Ħ 22 6,0;6,23 | 16,0;16,23 | 6,10;16,10 | 3,18;19,18
ħ 17 6,0;6,18 | 6,12;11,12,A-0.414;14,9;14,0 | 6,23;6,18 | 3,18;9,18
ł 12 6,18;6,2,A0.414;8,0 | 3,9;9,13
ŋ 14 3,0;3,12;8,12,A-0.414;11,9;11,-6;10,-6,A-0.414;7,-3
œ 22 11,4,A-1;3,4;3,8,A-1;11,8;11,4 | 11,6;19,6;19,8,A1;11,8;11,3,A0.414;14,0;19,0
Ⱦ 16 3,18;13,18 | 8,18;8,0 | 4,6;12,12
// Greek
Α 18 3,0;9,18;15,0 | 5,5;13,5
Β 16 3,0;3,18;7.5,18,A-1;7.5,9;3,9;8.5,9,A-1;8.5,0;3,0
Γ 15 3,0;3,18;12,18
Δ 18 3,0;9,18;15,0;3,0
Ε 15 12,0;3,0;3,18;12,18 | 3,9;10,9
Ζ 16 3,18;13,18;3,0;13,0
Η 16 3,0;3,18 | 13,0;13,18 | 3,9;13,9
Θ 16 3,13,A-1;13,13;13,5,A-1;3,5;3,13 | 7,9;9,9
Ι 6 3,0;3,18
Κ 15 3,0;3,18 | 12,18;3,7.37 | 12,0;6.28,11
Λ 18 3,0;9,18;15,0
Μ 18 3,0;3,18;9,8;15,18;15,0
Ν 16 3,0;3,18;13,0;13,18
Ξ 16 3,0;13,0 | 6,9;10,9 | 3,18;13,18
Ο 16 3,13,A-1;13,13;13,5,A-1;3,5;3,13
Π 16 3,0;3,18;13,18;13,0
Ρ 16.05 3,0;3,18;8.5,18,A-1;8.5,8.9;4,8.9
Σ 16 13,0;3,0;7,9;3,18;13,18
Τ 16 3,18;13,18 | 8,18;8,0
Υ 16 3,18;8,8.93;13,18 | 8,0;8,9
Φ 20 6,0;10,0;10,18;14,18 | 9,3,A-1;9,15;11,15,A-1;11,3;9,3
Χ 16 3,0;13,18 | 3,18;13,0
Ψ 18 9,0;9,18 | 3,18;3,11,A1;15,11;15,18
Ω 18 3,0;6,0;6,4.8,A-0.268;3,10;3,12,A-1;15,12;15,10,A-0.268;12,4.8;12,0;15,0
α 17 13,12;8.77,1.85,A-0.82;3,3;3,9,A-0.833;8.81,10.06;12.13,1.29,A0.312;14,0
β 16 3,-6;3,14,A-0.414;7,18;9,18,A-0.414;12,15;12,13,A-0.414;9,10,A-0.414;13,6;13,4,A-0.414;9,0
γ 16 3,12,A-0.277;12,-3,A-1;6,-3,A-0.222;13,12
δ 14 11,8,A1;3,8;3,4,A1;11,4;11,8,A0.246;9.28,11.29;4.86,14.36,A-0.735;6,18;10,18
ε 14 11,1,A-0.099;6,0,A-1;6,6;7,6;6,6,A-1;6,12,A-0.099;11,11
ζ 14 9,-6,A0.414;11,-4;11,-2,A0.414;9,0;6,0,A-0.527;3.2,4.08,A-0.094;10,15;5,15,A-0.414;3,17;3,18
η 16 3,12,A-0.414;5,10;5,0 | 5,8,A-1;13,8;13,-6
θ 16 3,9,A-0.28;5.5,18,A-0.72;10.5,18,A-0.28;13,9,A-0.28;10.5,0,A-0.72;5.5,0,A-0.28;3,9 | 5.2,9;10.8,9
ς 16 12,9;12,10,A-0.414;10,12;6,12,A-1;6,1;9,1,A-0.3;11,-1;10,-3.5,A-0.4;7,-6
ϑ 19 3,6;4,6,A-0.414;6,4,A1;14,4;14,14.5,A2.414;10.5,11;16,11
ι 12.82 3,12;3,4,A0.668;9.83,1.17
κ 16 3,12,A-0.414;5,10;5,0 | 12,12;5,3.35 | 13,0,A-0.26;11.3,0.95;7.8,6.61
λ 16 4,18,A-0.321;5.89,16.65;11.11,1.35,A0.321;13,0 | 3,0;7.5,11
μ 16 3,-6;3,12 | 3,4,A1;11,4 | 11,12;11,2,A0.414;13,0
ν 16 3,12,A-0.359;4.96,10.39;7,0,A0.164;13,12
ξ 16 3,18,A0.414;5,16;11,16 | 8,16,A1;8,10;11,10 | 8,10,A1;8,0;11,0,A-0.414;13,-2;13,-4,A-0.414;11,-6
ο 14 3,8,A-1;11,8;11,4,A-1;3,4;3,8
π 18 4,0,A0.414;6,2;6,12 | 3,12;15,12 | 12,12;12,2,A0.414;14,0
ρ 14 3,4,A1;11,4;11,8,A1;3,8;3,4,A0.162;3.8,1.6;5,0,A-0.333;5,-6
σ 17 3,8,A-1;11,8;11,4,A-1;3,4;3,8 | 7,12;12,12,A0.414;14,14
τ 17 3,12;14,12 | 8,12;8,3,A0.414;11,0
υ 18 3,12,A-0.414;5,10;5,4,A0.414;9,0;11,0,A0.414;15,4;15,12
φ 18 3,12;3,6,A1;15,6;15,9,A1;9,9;9,-6
χ 16 4,-6;12,12 | 3,12,A-0.305;4.85,10.75;11.15,-4.75,A0.305;13,-6
ψ 18 3,12;3,6,A1;15,6;15,12 | 9,16;9,-6
ω 20 4.5,12,A0.093;3,4,A0.414;7,0,A0.414;10,3;10,6;10,3,A0.414;13,0,A0.414;17,4,A0.093;15.5,12
// math, currency and drafting symbols
₧ 22 3,-4;3,14;7,14,A-1;7,4;3,4 | 14,4;19,4 | 16,-4;16,8
℄ 16 9,5;5,5,A-0.414;3,7;3,13,A-0.414;5,15;9,15 | 13,0;7,0;7,10
↷ 22 3,0,A-1;17,0 | 19,6;17,0;11.43,3
∅ 18 9,3,A-1;9,15,A-1;9,3 | 6,0;12,18
∑ 19 16,2,A-0.318;13.17,0;3,0;9,9;3,18;13,18
√ 25 3,12;7,0;15,26;22,26
∞ 20 10,9,A-1;17,9,A-1;10,9,A1;3,9,A1;10,9
∡ 18 15,0;3,6;15,12 | 11,0;11,12
∫ 14 3,-6;4,-6,A0.414;7,-3;7,23,A-0.414;10,26;11,26
≈ 14 3,3;3.8,3.6,A-0.333;6.2,3.6;7.8,2.4,A0.333;10.2,2.4;11,3 | 3,9;3.8,9.6,A-0.333;6.2,9.6;7.8,8.4,A0.333;10.2,8.4;11,9
≙ 14 3,2;11,2 | 3,8;11,8 | 3,14;7,18;11,14
≠ 14 3,3;11,3 | 3,9;11,9 | 4,0;9,12
≡ 14 3,1;11,1 | 3,6;11,6 | 3,11;11,11
≤ 14 3,1;11,1 | 11,6;3,9;11,12
≥ 14 3,1;11,1 | 3,6;11,9;3,12
⊲ 18 15,0;3,6;15,12;15,0
⊳ 18 3,12;15,6;3,0;3,12
⋂ 14 3,0;3,13,A-1;11,13;11,0
□ 18 3,0;15,0;15,12;3,12;3,0
ⱦ 12 5,0;5,18 | 3,12;9,12 | 3,4;7,6

// combining marks (zero advance), taken from NormStroke accented letters; placed over / under the base letter
̀ 0 0,3;4,0
́ 0 0,0;4,3
̂ 0 0,0;3,3;6,0
̃ 0 0,0;0.8,0.6,A-0.333;3.2,0.6;4.8,-0.6,A0.333;7.2,-0.6;8,0
̄ 0 0,0;10,0
̆ 0 0,3,A1;6,3
̇ 0 0,0;0,2
̈ 0 0,0;0,1 | 6,0;6,1
̊ 0 0,2.5,A-1;5,2.5,A-1;0,2.5
̋ 0 0,0;2,3 | 6,0;8,3
̌ 0 0,3;3,0;6,3
̧ 0 1,0;0,-4
̨ 0 1,0;0,-4
`;
const GRID = 18; // cap height in grid units

/**
 * parseFont(src) → Map(char → { adv, subs }), subs = strokes, each a list of [x, y, bulge] vertices.
 * bulge belongs to the segment leaving the vertex (0 = line).
 */
export function parseFont(src) {
  const glyphs = new Map();
  for (const raw of String(src).split("\n")) {
    if (!raw || raw.startsWith("//")) continue;
    const space = raw.startsWith("  ");
    const ch = space ? " " : raw[0];
    const [adv, ...rest] = raw.slice(space ? 2 : 1).trim().split(/\s+/);
    const body = rest.join(" ");
    const subs = body ? body.split(" | ").map((sub) => sub.split(";").map((v) => {
      const [x, y, a] = v.split(",");
      return [Number(x), Number(y), a ? Number(a.slice(1)) : 0];
    })) : [];
    glyphs.set(ch, { adv: Number(adv), subs });
  }
  return glyphs;
}

const FONT = parseFont(NORM_STROKE);
const ALIAS = { "\u2212": "-", "\u2013": "-", "\u2014": "-", "\u00a0": " ", "\u00b5": "\u03bc" };
const isBelow = (m) => m === "\u0327" || m === "\u0328"; // cedilla, ogonek

// ---- strokes → turtle segments -------------------------------------------------------------------
const UP = { width: 0 };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Collects turtle segments [s, dtheta, penUp]; tracks the pen (x, y, heading) and the ink box. */
class Turtle {
  constructor() { this.x = 0; this.y = 0; this.h = 0; this.items = []; this.ink = null; }
  turnTo(a, up) { const t = wrap(a - this.h); if (Math.abs(t) > 1e-12) this.items.push([0, t, up]); this.h += t; }
  mark(x, y) {
    const b = this.ink || (this.ink = { xMin: x, xMax: x, yMin: y, yMax: y });
    b.xMin = Math.min(b.xMin, x); b.xMax = Math.max(b.xMax, x); b.yMin = Math.min(b.yMin, y); b.yMax = Math.max(b.yMax, y);
  }
  lineTo(x, y, down) {
    const d = Math.hypot(x - this.x, y - this.y);
    if (d > 1e-12) { this.turnTo(Math.atan2(y - this.y, x - this.x), !down); this.items.push([d, 0, !down]); }
    if (down) { this.mark(this.x, this.y); this.mark(x, y); }
    this.x = x; this.y = y;
  }
  /** arc from the pen to (x, y) with bulge b: sweep = 4·atan(b), one seg(arcLength, sweep) */
  bulgeTo(x, y, b) {
    const dx = x - this.x, dy = y - this.y, chord = Math.hypot(dx, dy), th = 4 * Math.atan(b);
    if (chord < 1e-12) return;
    if (Math.abs(th) < 1e-9) { this.lineTo(x, y, true); return; }
    const half = Math.abs(th) / 2, r = chord / (2 * Math.sin(half)), tan0 = Math.atan2(dy, dx) - th / 2;
    this.turnTo(tan0, false);
    this.items.push([(chord * half) / Math.sin(half), th, false]);
    const sg = Math.sign(th), cx = this.x - r * Math.sin(tan0) * sg, cy = this.y + r * Math.cos(tan0) * sg;
    const a0 = Math.atan2(this.y - cy, this.x - cx);
    for (let k = 0; k <= 16; k++) this.mark(cx + r * Math.cos(a0 + (th * k) / 16), cy + r * Math.sin(a0 + (th * k) / 16));
    this.x = x; this.y = y; this.h = tan0 + th;
  }
}

/** draws strokes (grid units) shifted by (dx, dy) into turtle t */
function drawSubs(t, subs, dx = 0, dy = 0) {
  for (const sub of subs) {
    t.lineTo(sub[0][0] + dx, sub[0][1] + dy, false);
    for (let i = 1; i < sub.length; i++) {
      const b = sub[i - 1][2], x = sub[i][0] + dx, y = sub[i][1] + dy;
      if (b) t.bulgeTo(x, y, b); else t.lineTo(x, y, true);
    }
    if (sub.length === 1) t.mark(sub[0][0] + dx, sub[0][1] + dy);
  }
}

// v108p: penDown = paint of the drawn strokes ({ width } in mm); pen-up travel moves always carry UP = { width: 0 } (invisible)
const blockOf = (items, penDown) => new Seq(items.map(([s, d, up]) => new Arc(s, d, up ? UP : penDown)));

/** glyph in grid units: { items, adv, ink }; dotless drops strokes that lie entirely above the x-height (the dot) */
export function glyph(ch, dotless = false) {
  ch = ALIAS[ch] ?? ch;
  const g = FONT.get(ch);
  const t = new Turtle();
  let adv, subs;
  if (!g) { // unknown character: a small box
    subs = [[[2, 1, 0], [2, 13, 0], [10, 13, 0], [10, 1, 0], [2, 1, 0]]];
    adv = 14;
  } else {
    subs = dotless ? g.subs.filter((s) => Math.min(...s.map((v) => v[1])) <= 13) : g.subs;
    adv = g.adv;
  }
  drawSubs(t, subs);
  t.lineTo(adv, 0, false);
  t.turnTo(0, true);
  return { items: t.items, block: blockOf(t.items), adv, ink: t.ink };
}

function union(ink, b, dx, dy) {
  if (!b) return ink;
  const q = { xMin: b.xMin + dx, xMax: b.xMax + dx, yMin: b.yMin + dy, yMax: b.yMax + dy };
  if (!ink) return q;
  return { xMin: Math.min(ink.xMin, q.xMin), xMax: Math.max(ink.xMax, q.xMax), yMin: Math.min(ink.yMin, q.yMin), yMax: Math.max(ink.yMax, q.yMax) };
}

/** appends items drawn in their own frame at (dx, dy), heading 0, to turtle t; t ends at (ex, ey) */
function append(t, items, dx, dy, ex, ey) {
  t.lineTo(dx, dy, false);
  t.turnTo(0, true);
  t.items.push(...items);
  for (const [s, dth] of items) { // follow the appended items to their end
    const m = dth / 2, ch = Math.abs(m) < 1e-12 ? s : (s * Math.sin(m)) / m;
    t.x += ch * Math.cos(t.h + m); t.y += ch * Math.sin(t.h + m); t.h += dth;
  }
  t.lineTo(ex, ey, false);
  t.turnTo(0, true);
}

/** one line in grid units → { items, width, ink } (starts at x = 0, heading 0, ends at (width, 0)) */
function layoutLine(str, tracking) {
  const t = new Turtle();
  let x = 0, ink = null, n = 0;
  for (const c of String(str)) {
    // a stored glyph (also "≠") is used as is; anything else is split into base letter + combining marks
    const chars = FONT.has(ALIAS[c] ?? c) ? [c] : [...c.normalize("NFD")];
    const base = chars[0], marks = chars.slice(1).filter((m) => FONT.has(m));
    const dotless = (base === "i" || base === "j") && marks.some((m) => !isBelow(m));
    const g = glyph(base, dotless);
    append(t, g.items, x, 0, x + g.adv, 0);
    ink = union(ink, g.ink, x, 0);
    for (const m of marks) {
      const mk = glyph(m);
      if (!mk.ink) continue;
      const cx = g.ink ? (g.ink.xMin + g.ink.xMax) / 2 : g.adv / 2;
      const dx = x + cx - (mk.ink.xMin + mk.ink.xMax) / 2;
      const gap = 2.25;
      const dy = isBelow(m) ? Math.min(g.ink ? g.ink.yMin : 0, 0) - 1.35 - mk.ink.yMax
        : (g.ink ? g.ink.yMax : 12) + gap - mk.ink.yMin;
      append(t, mk.items, dx, dy, x + g.adv, 0);
      ink = union(ink, mk.ink, dx, dy);
    }
    x += g.adv + tracking;
    n++;
  }
  if (n) x -= tracking;
  t.lineTo(x, 0, false);
  return { items: t.items, width: x, ink };
}

function optsOf(o) {
  return { height: 5, align: "left", valign: "baseline", lineSpacing: 1.8, tracking: 0, ...(o || {}) };
}

/** laid-out text in grid units, including alignment shifts: { items, ink, width } */
function layout(str, o) {
  const k = o.height / GRID;
  const lines = String(str).split("\n").map((s) => layoutLine(s, o.tracking / k));
  const width = Math.max(0, ...lines.map((l) => l.width));
  const lh = o.lineSpacing * GRID;
  const t = new Turtle();
  let ink = null;
  lines.forEach((lay, li) => {
    const dx = o.align === "center" ? -lay.width / 2 : o.align === "right" ? -lay.width : 0;
    const dy = -li * lh;
    append(t, lay.items, dx, dy, dx + lay.width, dy);
    ink = union(ink, lay.ink, dx, dy);
  });
  let vy = 0;
  if (ink) {
    if (o.valign === "bottom") vy = -ink.yMin;
    else if (o.valign === "top") vy = -ink.yMax;
    else if (o.valign === "middle") vy = -(ink.yMin + ink.yMax) / 2;
  }
  const items = [];
  if (vy) items.push([0, Math.PI / 2, true], [vy, 0, true], [0, -Math.PI / 2, true]);
  items.push(...t.items);
  if (ink) ink = { ...ink, yMin: ink.yMin + vy, yMax: ink.yMax + vy };
  return { items, ink, width };
}

/**
 * text(str, { height = 5, align = "left" | "center" | "right", valign = "baseline" | "bottom" | "middle" | "top",
 *             lineSpacing = 1.8, tracking = 0, width = height / 10 }) → Block (ISO 3098 Type B, single stroke).
 * height = cap height in mm; tracking = extra space between characters in mm; "\n" starts a new line.
 * Accents may be typed directly (ñ, ü, é, ç …); Greek and math symbols (α, Ω, ≤, ∑ …) are drawn from the table.
 */
export function text(str, opts) {
  const o = optsOf(opts);
  // v108p: ISO 3098 Type B line width d = h / 10 (5 mm text → 0.5 mm, 7 mm → 0.7 mm); opts.width overrides it.
  // Scale only multiplies lengths, so the width stays in mm.
  const width = o.width != null ? Number(o.width) : o.height / 10;
  return new Scale(blockOf(layout(str, o).items, { width }), o.height / GRID);
}

/** measureText(str, opts) → { width, height, xMin, xMax, yMin, yMax } in mm, in the frame of text(str, opts) */
export function measureText(str, opts) {
  const o = optsOf(opts);
  const L = layout(str, o), k = o.height / GRID;
  const b = L.ink || { xMin: 0, xMax: 0, yMin: 0, yMax: 0 };
  return { width: L.width * k, height: (b.yMax - b.yMin) * k, xMin: b.xMin * k, xMax: b.xMax * k, yMin: b.yMin * k, yMax: b.yMax * k };
}

/**
 * dim(p0, p1, label?, { offset = 8, textHeight = 3.5, extGap = 1, extOver = 2, arrowL = 3, arrowW = 1, decimals = 1, unit = "" })
 * Linear dimension between p0 and p1: extension lines, dimension line with arrowheads at both ends, label centred
 * above the dimension line (default: the distance, to "decimals" places, + unit). Positive offset is to the left of p0 → p1.
 */
export function dim(p0, p1, label, opts = {}) {
  const { offset = 8, textHeight = 3.5, extGap = 1, extOver = 2, arrowL = 3, arrowW = 1, decimals = 1, unit = "" } = opts;
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], L = Math.hypot(dx, dy);
  if (!(L > 0)) throw new Error("dim: p0 and p1 coincide");
  const a = Math.atan2(dy, dx);
  const side = offset < 0 ? -1 : 1, off = Math.abs(offset);
  const parts = [];
  const thin = { width: textHeight / 20 }; // v108p: dimension / extension lines at half the text line width (ISO 128)
  const put = (x, y, th, b) => parts.push(placeat([x, y, th], b));
  // local frame: origin p0, x along p0 → p1, y to the left
  const c = Math.cos(a), s = Math.sin(a);
  const P = (x, y) => [p0[0] + x * c - y * s, p0[1] + x * s + y * c];
  for (const x of [0, L]) {
    const [ex, ey] = P(x, side * extGap);
    put(ex, ey, a + side * Math.PI / 2, new Arc(off - extGap + extOver, 0, thin));
  }
  const [ax, ay] = P(0, side * off);
  // dimension line + open arrowheads (tips at both ends, pointing outward)
  const line = new Turtle();
  for (const w of [1, -1]) { line.lineTo(arrowL, (w * arrowW) / 2, true); line.lineTo(0, 0, false); }
  line.turnTo(0, true);
  line.lineTo(L, 0, true);
  for (const w of [1, -1]) { line.lineTo(L - arrowL, (w * arrowW) / 2, true); line.lineTo(L, 0, false); }
  put(ax, ay, a, blockOf(line.items, thin));
  if (label == null) label = L.toFixed(decimals) + unit;
  let ta = a;
  if (Math.cos(a) < -1e-9 || (Math.abs(Math.cos(a)) < 1e-9 && Math.sin(a) < 0)) ta = a + Math.PI; // read from below / right
  const tb = text(String(label), { height: textHeight, align: "center" });
  const [mx, my] = P(L / 2, side * off + (side > 0 ? 0.35 * textHeight : -1.35 * textHeight) * (Math.abs(ta - a) > 1 ? -1 : 1));
  put(mx, my, ta, tb);
  return new Seq(parts);
}

/** v108n: app-only example (registered by drawing_anyui_main.js, not in the ESP32 flash). Not in the Gallery. */
export const FONT_EXAMPLES = {
  "Examples/isoText": "// Examples/isoText (v108p: line width = height / 10): ISO 3098 Type B text (Norm Stroke, CC0) for 2D previews and dimensions.\n// load(\"font\") is app-only. text(str, {height, align, valign, lineSpacing, tracking}) returns a block;\n// accents can be typed directly (normalize NFD), plus Greek letters and math symbols. dim(p0, p1, label?, opts) draws a dimension.\nconst { seq, seg, placeat } = await load(\"blocks\");\nconst { text, dim } = await load(\"font\");\n\nconst rect = (w, h) => seq(seg(w, 0), seg(0, Math.PI / 2), seg(h, 0), seg(0, Math.PI / 2), seg(w, 0), seg(0, Math.PI / 2), seg(h, 0), seg(0, Math.PI / 2));\nconst circle = (r) => placeat([r, 0, Math.PI / 2], seg(2 * Math.PI * r, 2 * Math.PI));\n\nreturn {\n  name: \"isoText\",\n  render2D: (ui) => {\n    ui.show(text(\"ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789\", { height: 6 }), { at: [0, 84], stroke: \"ink\" });\n    ui.show(text(\"abcdefghijklmnopqrstuvwxyz  !\\\"#$%&'()*+,-./:;<=>?@[\\\\]^_`{|}~\", { height: 6 }), { at: [0, 72], stroke: \"ink\" });\n    ui.show(text(\"naïve café über Größe Straße España Ø25±0.1 45°\", { height: 6 }), { at: [0, 60], stroke: \"ink\" });\n    ui.show(text(\"ñ Ñ ã õ  ç Ç  å Å  ß Æ æ œ Ð ð þ ł\", { height: 6 }), { at: [0, 48], stroke: \"ink\" });\n    ui.show(text(\"ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ\", { height: 6 }), { at: [0, 36], stroke: \"ink\" });\n    ui.show(text(\"αβγδεζηθικλμνξοπρστυφχψω  θϑ φ ς\", { height: 6 }), { at: [0, 24], stroke: \"ink\" });\n    ui.show(text(\"∑ ∫ √ ≤ ≥ ≠ ≈ ∞ ∅ ∡ ℄ ≡ × ÷ □ ⋂\", { height: 6 }), { at: [0, 12], stroke: \"ink\" });\n    ui.show(text(\"θ = 2πr, Δx ≤ ±0.1\", { height: 6 }), { at: [0, 0], stroke: \"ink\" });\n    // dimensioned rectangle 60 x 30 and circle Ø24\n    ui.show(rect(60, 30), { at: [0, -50], stroke: \"ink\" });\n    ui.show(dim([0, -50], [60, -50], undefined, { offset: -8 }), { stroke: \"ink\" });\n    ui.show(dim([60, -50], [60, -20]), { stroke: \"ink\" });\n    ui.show(circle(12), { at: [100, -35], stroke: \"ink\" });\n    ui.show(dim([88, -35], [112, -35], \"Ø24\", { offset: 20 }), { stroke: \"ink\" });\n    ui.show(text(\"5 mm\", { height: 5 }), { at: [0, -74], stroke: \"ink\" });\n    ui.show(text(\"7 mm\", { height: 7 }), { at: [24, -74], stroke: \"ink\" });\n       ui.show(text(\"ISO 3098 Type B\", { height: 4, align: \"center\" }), { at: [78, -73], stroke: \"ink\" });\n  },\n};\n",
};
