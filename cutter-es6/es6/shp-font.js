
/**
 * v108m: ISO 3098/1 Lettering B (AutoCAD .shp) as 2D text for previews and dimensions. App only:
 * drawing_anyui_main.js registers it as load("font"); it is not in the ESP32 flash.
 *
 * A .shp glyph is a list of relative moves (lines, octant arcs, bulge arcs, pen up / down) that starts at
 * (0, 0) on the baseline and ends at (advance, 0), so glyphs chain by concatenation. Each glyph becomes a
 * blocks.js Block of seg(s, dtheta) arcs (pen-up moves have width 0) that ends at (advance, 0), heading 0.
 */
import { Arc, Seq, Scale, placeat } from "./blocks.js";

export const SHP_ISO3098B = "*0,4,ISO3098/1, Lettering B, 20/09/88\n20,6,2,0\n*10,9,lf\n2,8,(0,-36),14,8,(30,36),0\n*32,9,spc\n2,8,(14,-0),14,8,(-14,-30),0\n*33,29,kexc\n2,14,8,(-1,-20),8,(1,1),1,8,(0,1),2,8,(0,5),1,8,(0,12),2,8,(5,-19),\n14,8,(-5,-10),0\n*34,29,kdblqt\n2,14,8,(-5,-20),8,(2,15),1,8,(1,4),2,8,(5,-4),1,8,(1,4),2,8,(5,-19),\n14,8,(-9,-10),0\n*35,45,kns\n2,14,8,(-8,-20),8,(1,7),1,8,(13,0),2,8,(1,6),1,8,(-13,0),2,8,(5,6),\n1,8,(-4,-18),2,8,(6,0),1,8,(4,18),2,8,(7,-19),14,8,(-12,-10),0\n*36,59,kds\n2,14,8,(-6,-20),8,(1,2),1,13,(5,-1,17),(3,1,16),(2,3,26),(-1,3,33),(-4,2,18),\n(-4,2,-18),(-1,3,-33),(2,3,-26),(3,1,-16),(5,-1,-17),(0,0),2,8,(-5,5),\n1,8,(0,-26),2,8,(10,3),14,8,(-10,-10),0\n*37,37,kpc\n2,14,8,(-13,-20),8,(1,15),1,10,(4,040),2,8,(18,4),1,8,(-12,-18),2,8,(10,4),\n1,10,(4,040),2,8,(13,-5),14,8,(-17,-10),0\n*38,51,kand\n2,14,8,(-7,-20),8,(11,1),1,8,(-7,11),13,(-1,4,-21),(3,3,-50),(3,-2,-44),\n(-1,-4,-37),(-6,-6,6),(-1,-3,24),(1,-2,27),(5,0,46),(6,5,0),(0,0),2,8,(5,-7),\n14,8,(-11,-10),0\n*39,21,kapos\n2,14,8,(-2,-20),8,(2,15),1,8,(1,4),2,8,(5,-19),14,8,(-6,-10),0\n*40,22,klp\n2,14,8,(-2,-20),8,(3,-1),1,12,(0,20,-25),2,8,(5,-19),14,8,(-6,-10),0\n*41,22,krp\n2,14,8,(-2,-20),8,(1,-1),1,12,(0,20,25),2,8,(7,-19),14,8,(-6,-10),0\n*42,37,kas\n2,14,8,(-6,-20),8,(1,4),1,8,(10,6),2,8,(0,-6),1,8,(-10,6),2,8,(5,3),\n1,8,(0,-12),2,8,(10,-1),14,8,(-10,-10),0\n*43,29,kpls\n2,14,8,(-5,-20),8,(1,7),1,8,(8,0),2,8,(-4,4),1,8,(0,-8),2,8,(9,-3),\n14,8,(-9,-10),0\n*44,21,kcma\n2,14,8,(-2,-20),8,(2,-3),1,8,(1,4),2,8,(5,-1),14,8,(-6,-10),0\n*45,21,ksub\n2,14,8,(-5,-20),8,(1,7),1,8,(8,0),2,8,(5,-7),14,8,(-9,-10),0\n*46,21,kper\n2,14,8,(-2,-20),8,(1,2),1,10,(1,040),2,8,(7,-2),14,8,(-6,-10),0\n*47,21,kdiv\n2,14,8,(-7,-20),8,(1,1),1,8,(12,18),2,8,(5,-19),14,8,(-11,-10),0\n*48,45,n0\n2,14,8,(-5,-20),8,(3,2),1,13,(4,0,64),(1,2,11),(0,12,18),(-1,2,11),(-4,0,64),\n(-1,-2,11),(0,-12,18),(1,-2,11),(0,0),2,8,(11,-2),14,8,(-9,-10),0\n*49,24,n1\n2,14,8,(-3,-20),8,(1,15),1,8,(4,4),8,(0,-18),2,8,(5,-1),14,8,(-7,-10),0\n*50,36,n2\n2,14,8,(-5,-20),8,(1,17),1,13,(4,2,-25),(4,-4,-58),(-1,-3,-16),(0,0),\n8,(-7,-11),8,(8,0),2,8,(5,-1),14,8,(-9,-10),0\n*51,44,n3\n2,14,8,(-5,-20),8,(1,1),1,8,(4,0),10,(4,062),8,(0,2),10,(4,002),2,8,(-2,0),\n1,8,(2,0),10,(4,064),8,(-4,0),2,8,(13,-19),14,8,(-9,-10),0\n*52,32,n4\n2,14,8,(-6,-20),8,(5,19),1,8,(-4,-14),8,(10,0),2,8,(-3,4),1,8,(0,-8),\n2,8,(8,-1),14,8,(-10,-10),0\n*53,39,n5\n2,14,8,(-5,-20),8,(1,1),1,8,(4,0),10,(4,062),8,(0,2),10,(4,002),9,(-4,0),\n(0,8),(8,0),(0,0),2,8,(5,-19),14,8,(-9,-10),0\n*54,37,n6\n2,14,8,(-5,-20),8,(7,19),1,12,(-6,-12,30),8,(0,-2),10,(4,044),8,(0,2),10,\n(4,002),8,(-3,0),2,8,(12,-11),14,8,(-9,-10),0\n*55,27,n7\n2,14,8,(-5,-20),8,(1,17),1,9,(0,2),(8,0),(-5,-18),(0,0),2,8,(10,-1),14,8,\n(-9,-10),0\n*56,38,n8\n2,14,8,(-5,-20),8,(1,5),1,10,(4,044),8,(0,2),10,(4,004),8,(0,-2),2,8,(4,6),\n1,10,(4,060),2,8,(9,-11),14,8,(-9,-10),0\n*57,37,n9\n2,14,8,(-5,-20),8,(3,1),1,12,(6,12,30),8,(0,2),10,(4,004),8,(0,-2),10,(4,042),\n8,(3,0),2,8,(6,-9),14,8,(-9,-10),0\n*58,29,kcol\n2,14,8,(-1,-20),8,(1,1),1,8,(0,1),2,8,(0,7),1,8,(0,1),2,8,(5,-10),\n14,8,(-5,-10),0\n*59,29,ksmc\n2,14,8,(-2,-20),8,(2,-3),1,8,(1,4),2,8,(0,8),1,8,(0,1),2,8,(5,-10),\n14,8,(-6,-10),0\n*60,24,klt\n2,14,8,(-5,-20),8,(9,3),1,8,(-8,4),8,(8,4),2,8,(5,-11),14,8,(-9,-10),0\n*61,29,keq\n2,14,8,(-5,-20),8,(1,4),1,8,(8,0),2,8,(-8,6),1,8,(8,0),2,8,(5,-10),\n14,8,(-9,-10),0\n*62,24,kgt\n2,14,8,(-5,-20),8,(1,3),1,8,(8,4),8,(-8,4),2,8,(13,-11),14,8,(-9,-10),0\n*63,44,kqm\n2,14,8,(-5,-20),8,(1,18),1,13,(4,1,-16),(4,-4,-53),(-2,-3,-38),(-2,-3,38),\n(0,0),8,(0,-2),2,8,(0,-5),1,8,(0,-1),2,8,(9,-1),14,8,(-9,-10),0\n*64,52,kea\n2,14,8,(-10,-20),8,(13,8),1,8,(0,6),8,(-3,0),10,(2,022),8,(0,-4),10,(2,042),\n8,(1,0),10,(2,062),10,(2,042),10,(4,062),10,(9,006),12,(5,1,13),2,8,(9,-2),\n14,8,(-14,-10),0\n*65,32,uca\n2,14,8,(-7,-20),8,(1,1),1,8,(6,18),8,(6,-18),2,8,(-10,5),1,8,(8,0),2,8,(7,-6),\n14,8,(-11,-10),0\n*66,36,ucb\n2,14,8,(-6,-20),8,(1,11),1,8,(5,0),10,(5,-024),9,(-5,0),(0,18),(5,0),(0,0),10,\n(4,-024),2,8,(10,-11),14,8,(-10,-10),0\n*67,33,ucc\n2,14,8,(-5,-20),8,(9,1),1,8,(-3,0),10,(5,-062),8,(0,8),10,(5,-042),8,(3,0),\n2,8,(5,-19),14,8,(-9,-10),0\n*68,36,ucd\n2,14,8,(-6,-20),8,(1,1),1,8,(0,18),8,(5,0),10,(5,-022),8,(0,-8),10,(5,-002),\n8,(-5,0),2,8,(15,-1),14,8,(-10,-10),0\n*69,35,uce\n2,14,8,(-5,-20),8,(9,1),1,9,(-8,0),(0,18),(8,0),(0,0),2,8,(-2,-8),1,8,(-6,0),\n2,8,(13,-11),14,8,(-9,-10),0\n*70,32,ucf\n2,14,8,(-5,-20),8,(1,1),1,8,(0,18),8,(8,0),2,8,(0,-8),1,8,(-8,0),2,8,(13,-11),\n14,8,(-9,-10),0\n*71,39,ucg\n2,14,8,(-6,-20),8,(9,11),1,9,(2,0),(0,-10),(-5,0),(0,0),10,(5,-062),8,(0,8),\n10,(5,-042),8,(5,0),2,8,(5,-19),14,8,(-10,-10),0\n*72,37,uch\n2,14,8,(-6,-20),8,(1,1),1,8,(0,18),2,8,(0,-8),1,8,(10,0),2,8,(0,8),\n1,8,(0,-18),2,8,(5,-1),14,8,(-10,-10),0\n*73,21,uci\n2,14,8,(-1,-20),8,(1,1),1,8,(0,18),2,8,(5,-19),14,8,(-5,-10),0\n*74,27,ucj\n2,14,8,(-4,-20),8,(1,1),1,8,(1,0),10,(5,062),8,(0,13),2,8,(5,-19),\n14,8,(-8,-10),0\n*75,37,uck\n2,14,8,(-6,-20),8,(1,1),1,8,(0,18),2,8,(10,0),1,8,(-10,-11),2,8,(3,3),\n1,8,(7,-10),2,8,(5,-1),14,8,(-10,-10),0\n*76,24,ucl\n2,14,8,(-5,-20),8,(1,19),1,8,(0,-18),8,(8,0),2,8,(5,-1),14,8,(-9,-10),0\n*77,29,ucm\n2,14,8,(-7,-20),8,(1,1),1,9,(0,18),(6,-10),(6,10),(0,-18),(0,0),2,8,(5,-1),\n14,8,(-11,-10),0\n*78,27,ucn\n2,14,8,(-6,-20),8,(1,1),1,9,(0,18),(10,-18),(0,18),(0,0),2,8,(5,-19),\n14,8,(-10,-10),0\n*79,30,uco\n2,14,8,(-6,-20),8,(1,6),1,10,(5,044),8,(0,8),10,(5,004),8,(0,-8),2,8,(15,-6),\n14,8,(-10,-10),0\n*80,30,ucp\n2,14,8,(-6,-20),8,(1,1),1,8,(0,18),8,(5,0),10,(5,-024),8,(-5,0),2,8,(15,-9),\n14,8,(-10,-10),0\n*81,38,ucq\n2,14,8,(-7,-20),8,(1,6),1,10,(5,044),8,(0,8),10,(5,004),8,(0,-8),2,8,(6,-1),\n1,8,(6,-4),2,8,(5,-1),14,8,(-11,-10),0\n*82,38,ucr\n2,14,8,(-6,-20),8,(1,1),1,8,(0,18),8,(5,0),10,(5,-024),8,(-5,0),2,8,(5,0),\n1,8,(5,-8),2,8,(5,-1),14,8,(-10,-10),0\n*83,51,ucs\n2,14,8,(-6,-20),8,(1,2),1,13,(5,-1,17),(3,1,16),(2,3,26),(-1,3,33),(-4,2,18),\n(-4,2,-18),(-1,3,-33),(2,3,-26),(3,1,-16),(5,-1,-17),(0,0),2,8,(5,-18),\n14,8,(-10,-10),0\n*84,29,uct\n2,14,8,(-6,-20),8,(1,19),1,8,(10,0),2,8,(-5,0),1,8,(0,-18),2,8,(10,-1),\n14,8,(-10,-10),0\n*85,27,ucu\n2,14,8,(-6,-20),8,(1,19),1,8,(0,-13),10,(5,044),8,(0,13),2,8,(5,-19),\n14,8,(-10,-10),0\n*86,24,ucv\n2,14,8,(-7,-20),8,(1,19),1,8,(6,-18),8,(6,18),2,8,(5,-19),14,8,(-11,-10),0\n*87,29,ucw\n2,14,8,(-9,-20),8,(1,19),1,9,(4,-18),(4,12),(4,-12),(4,18),(0,0),2,8,(5,-19),\n14,8,(-13,-10),0\n*88,29,ucx\n2,14,8,(-7,-20),8,(1,1),1,8,(12,18),2,8,(-12,0),1,8,(12,-18),2,8,(5,-1),\n14,8,(-11,-10),0\n*89,32,ucy\n2,14,8,(-7,-20),8,(1,19),1,8,(6,-8),8,(6,8),2,8,(-6,-8),1,8,(0,-10),\n2,8,(11,-1),14,8,(-11,-10),0\n*90,27,ucz\n2,14,8,(-6,-20),8,(1,19),1,9,(10,0),(-10,-18),(10,0),(0,0),2,8,(5,-1),\n14,8,(-10,-10),0\n*91,27,klb\n2,14,8,(-2,-20),8,(3,-1),1,9,(-2,0),(0,20),(2,0),(0,0),2,8,(5,-19),\n14,8,(-6,-10),0\n*92,21,kbkslsh\n2,14,8,(-7,-20),8,(1,19),1,8,(12,-18),2,8,(5,-1),14,8,(-11,-10),0\n*93,27,krb\n2,14,8,(-2,-20),8,(1,-1),1,9,(2,0),(0,20),(-2,0),(0,0),2,8,(7,-19),\n14,8,(-6,-10),0\n*94,24,kcaret\n2,14,8,(-6,-20),8,(1,15),1,8,(5,4),8,(5,-4),2,8,(5,-15),14,8,(-10,-10),0\n*95,21,kundrl\n2,14,8,(-7,-20),8,(1,-3),1,8,(12,0),2,8,(5,3),14,8,(-11,-10),0\n*96,21,krvap\n2,14,8,(-2,-20),8,(2,19),1,8,(1,-4),2,8,(5,-15),14,8,(-6,-10),0\n*97,47,lca\n2,14,8,(-6,-20),8,(1,4),1,8,(0,6),10,(3,-042),8,(5,0),8,(0,-9),10,(3,-002),\n8,(-2,0),10,(3,-062),2,8,(8,-2),1,8,(2,-1),2,8,(5,-1),14,8,(-10,-10),0\n*98,36,lcb\n2,14,8,(-5,-20),8,(1,19),1,8,(0,-18),8,(5,0),10,(3,062),8,(0,6),10,(3,002),\n8,(-5,0),2,8,(13,-13),14,8,(-9,-10),0\n*99,33,lcc\n2,14,8,(-4,-20),8,(7,13),1,8,(-3,0),10,(3,022),8,(0,-6),10,(3,042),8,(3,0),\n2,8,(5,-1),14,8,(-8,-10),0\n*100,36,lcd\n2,14,8,(-5,-20),8,(9,19),1,8,(0,-18),8,(-5,0),10,(3,-062),8,(0,6),10,(3,-042),\n8,(5,0),2,8,(5,-13),14,8,(-9,-10),0\n*101,36,lce\n2,14,8,(-5,-20),8,(1,7),1,8,(8,0),8,(0,2),10,(4,004),8,(0,-5),10,(3,042),\n8,(5,0),2,8,(5,-1),14,8,(-9,-10),0\n*102,35,lcf\n2,14,8,(-4,-20),8,(7,19),1,8,(-1,0),10,(3,022),8,(0,-15),2,8,(-2,12),\n1,8,(6,0),2,8,(5,-13),14,8,(-8,-10),0\n*103,42,lcg\n2,14,8,(-5,-20),8,(9,1),1,8,(-5,0),10,(3,-062),8,(0,6),10,(3,-042),8,(5,0),\n8,(0,-15),10,(3,-002),8,(-4,0),2,8,(12,5),14,8,(-9,-10),0\n*104,35,lch\n2,14,8,(-5,-20),8,(1,1),1,8,(0,18),2,8,(0,-6),1,8,(5,0),10,(3,-022),8,(0,-9),\n2,8,(5,-1),14,8,(-9,-10),0\n*105,29,lci\n2,14,8,(-1,-20),8,(1,1),1,8,(0,12),2,8,(0,5),1,8,(0,1),2,8,(5,-19),\n14,8,(-5,-10),0\n*106,35,lcj\n2,14,8,(-3,-20),8,(1,-5),1,8,(1,0),10,(3,062),8,(0,15),2,8,(0,5),1,8,(0,1),\n2,8,(5,-19),14,8,(-7,-10),0\n*107,37,lck\n2,14,8,(-5,-20),8,(1,1),1,8,(0,18),2,8,(8,-6),1,8,(-8,-7),2,8,(3,2),\n1,8,(5,-7),2,8,(5,-1),14,8,(-9,-10),0\n*108,24,lcl\n2,14,8,(-2,-20),8,(1,19),1,8,(0,-16),10,(2,042),2,8,(5,-1),14,8,(-6,-10),0\n*109,38,lcm\n2,14,8,(-7,-20),8,(1,1),1,8,(0,12),8,(9,0),10,(3,-022),8,(0,-9),2,8,(-6,12),\n1,8,(0,-12),2,8,(11,-1),14,8,(-11,-10),0\n*110,30,lcn\n2,14,8,(-5,-20),8,(1,1),1,8,(0,12),8,(5,0),10,(3,-022),8,(0,-9),2,8,(5,-1),\n14,8,(-9,-10),0\n*111,30,lco\n2,14,8,(-5,-20),8,(1,5),1,10,(4,044),8,(0,4),10,(4,004),8,(0,-4),2,8,(13,-5),\n14,8,(-9,-10),0\n*112,36,lcp\n2,14,8,(-5,-20),8,(1,-5),1,8,(0,18),8,(5,0),10,(3,-022),8,(0,-6),10,(3,-002),\n8,(-5,0),2,8,(13,-1),14,8,(-9,-10),0\n*113,36,lcq\n2,14,8,(-5,-20),8,(9,-5),1,8,(0,18),8,(-5,0),10,(3,022),8,(0,-6),10,(3,042),\n8,(5,0),2,8,(5,-1),14,8,(-9,-10),0\n*114,27,lcr\n2,14,8,(-4,-20),8,(1,1),1,8,(0,12),8,(4,0),10,(2,-022),2,8,(5,-11),\n14,8,(-8,-10),0\n*115,48,lcs\n2,14,8,(-5,-20),8,(1,2),1,13,(3,-1,21),(1,0,0),(3,1,21),(0,3,64),(-6,4,0),\n(0,3,-64),(3,1,-21),(1,0,0),(3,-1,-21),(0,0),2,8,(5,-12),14,8,(-9,-10),0\n*116,29,lct\n2,14,8,(-4,-20),8,(3,1),1,8,(0,18),2,8,(-2,-6),1,8,(6,0),2,8,(5,-13),14,8,\n(-8,-10),0\n*117,30,lcu\n2,14,8,(-5,-20),8,(1,13),1,8,(0,-9),10,(3,042),8,(5,0),8,(0,12),2,8,(5,-13),\n14,8,(-9,-10),0\n*118,24,lcv\n2,14,8,(-5,-20),8,(1,13),1,8,(4,-12),8,(4,12),2,8,(5,-13),14,8,(-9,-10),0\n*119,29,lcw\n2,14,8,(-7,-20),8,(1,13),1,9,(3,-12),(3,8),(3,-8),(3,12),(0,0),2,8,(5,-13),\n14,8,(-11,-10),0\n*120,29,lcx\n2,14,8,(-5,-20),8,(1,1),1,8,(8,12),2,8,(-8,0),1,8,(8,-12),2,8,(5,-1),\n14,8,(-9,-10),0\n*121,36,lcy\n2,14,8,(-5,-20),8,(1,13),1,8,(4,-12),2,8,(4,12),1,8,(-5,-17),12,(-2,-1,-37),\n8,(-1,0),2,8,(13,5),14,8,(-9,-10),0\n*122,27,lcz\n2,14,8,(-5,-20),8,(1,13),1,9,(8,0),(-8,-12),(8,0),(0,0),2,8,(5,-1),\n14,8,(-9,-10),0\n*123,39,klbr\n2,14,8,(-3,-20),8,(5,-1),1,13,(-2,5,-86),(0,4,54),(-2,1,19),(2,1,19),(0,4,54),\n(2,5,-86),(0,0),2,8,(5,-19),14,8,(-7,-10),0\n*124,21,kvbar\n2,14,8,(-1,-20),8,(1,-5),1,8,(0,30),2,8,(5,-25),14,8,(-5,-10),0\n*125,39,krbr\n2,14,8,(-3,-20),8,(1,-1),1,13,(2,5,86),(0,4,-54),(2,1,-19),(-2,1,-19),\n(0,4,-54),(-2,5,86),(0,0),2,8,(9,-19),14,8,(-7,-10),0\n*126,30,ktilde\n2,14,8,(-7,-20),8,(1,9),1,13,(4,2,-78),(4,-3,0),(4,2,78),(0,0),2,8,(5,-10),\n14,8,(-11,-10),0\n*127,21,kdeg\n2,14,8,(-3,-20),8,(1,17),1,10,(2,040),2,8,(9,-17),14,8,(-7,-10),0\n*128,37,kpls-min\n2,14,8,(-5,-20),8,(1,1),1,8,(8,0),2,8,(-8,9),1,8,(8,0),2,8,(-4,4),1,8,(0,-8),\n2,8,(9,-6),14,8,(-9,-10),0\n*129,29,kdiam\n2,14,8,(-10,-20),8,(2,-3),1,8,(16,26),2,8,(-8,-4),1,10,(9,020),2,8,(18,-19),\n14,8,(-18,-10),0\n";

const TAU = 2 * Math.PI;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** number token: leading 0 = octal (AutoCAD shape bytes such as 040), else decimal; sign kept */
function num(t) {
  const neg = t.startsWith("-");
  const u = neg ? t.slice(1) : t.startsWith("+") ? t.slice(1) : t;
  const v = /^0[0-7]+$/.test(u) ? parseInt(u, 8) : Number(u);
  if (!Number.isFinite(v)) throw new Error("shp: bad number " + t);
  return neg ? -v : v;
}

/**
 * parseShp(src) → { above, below, glyphs: Map(code → { code, name, cmds }) }
 * cmds: ["down"] ["up"] ["line", dx, dy] ["arc", r, sweep, startAngle] ["bulge", dx, dy, sweep]; horizontal text
 * (code 14 skips the next command, which only applies to vertical text).
 */
export function parseShp(src) {
  const font = { above: 0, below: 0, glyphs: new Map() };
  let cur = null;
  for (const raw of String(src).split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, "").trim();
    if (!line) continue;
    if (line.startsWith("*")) {
      const [code, , name = ""] = line.slice(1).split(",").map((s) => s.trim());
      cur = { code: num(code), name, toks: [] };
      if (cur.code !== 0) font.glyphs.set(cur.code, cur);
      continue;
    }
    const toks = line.split(/[\s,()]+/).filter(Boolean);
    if (!cur) continue;
    if (cur.code === 0 && !font.above) { font.above = num(toks[0]); font.below = num(toks[1]); continue; }
    cur.toks.push(...toks);
  }
  for (const g of font.glyphs.values()) { g.cmds = decode(g.toks, g.code); delete g.toks; }
  return font;
}

function decode(toks, code) {
  const cmds = [];
  let i = 0, skip = false;
  const take = () => { if (i >= toks.length) throw new Error("shp: glyph " + code + " ends early"); return num(toks[i++]); };
  const pair = () => { const dx = take(), dy = take(); return [dx, dy]; };
  while (i < toks.length) {
    const op = take();
    const out = [];
    if (op === 0) break;
    else if (op === 1) out.push(["down"]);
    else if (op === 2) out.push(["up"]);
    else if (op === 8) { const [dx, dy] = pair(); out.push(["line", dx, dy]); }
    else if (op === 9) { for (;;) { const [dx, dy] = pair(); if (!dx && !dy) break; out.push(["line", dx, dy]); } }
    else if (op === 10) {
      const r = take(), sb = take(), b = Math.abs(sb); // negative = clockwise
      const neg = sb < 0;
      const start = ((b >> 3) & 7) * (Math.PI / 4);
      const n = b & 7 || 8;
      out.push(["arc", r, (neg ? -1 : 1) * n * (Math.PI / 4), start]);
    } else if (op === 12) { const [dx, dy] = pair(); out.push(["bulge", dx, dy, 4 * Math.atan(take() / 127)]); }
    else if (op === 13) { for (;;) { const [dx, dy] = pair(); if (!dx && !dy) break; out.push(["bulge", dx, dy, 4 * Math.atan(take() / 127)]); } }
    else if (op === 14) { skip = true; continue; }
    else throw new Error("shp: glyph " + code + " unsupported code " + op);
    if (skip) { skip = false; continue; }
    cmds.push(...out);
  }
  return cmds;
}

// ---- geometry → turtle segments -------------------------------------------------------------------
const UP = { width: 0 };

/** Collects turtle segments; tracks the pen (x, y, heading). Items are [s, dtheta, penUp]. */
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
  /** arc of radius r from the current point, starting tangent angle tan0, signed sweep th */
  arcTan(r, tan0, th, down) {
    this.turnTo(tan0, !down);
    this.items.push([r * Math.abs(th), th, !down]);
    const cx = this.x - r * Math.sin(tan0) * Math.sign(th || 1), cy = this.y + r * Math.cos(tan0) * Math.sign(th || 1);
    if (down) { // sample the arc for the ink box
      for (let k = 0; k <= 16; k++) {
        const a = Math.atan2(this.y - cy, this.x - cx) + (th * k) / 16;
        this.mark(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
    }
    const a0 = Math.atan2(this.y - cy, this.x - cx);
    this.x = cx + r * Math.cos(a0 + th); this.y = cy + r * Math.sin(a0 + th);
    this.h = tan0 + th;
  }
  moveTo(x, y, down = false) { this.lineTo(x, y, down); }
  end(adv) { this.lineTo(adv, 0, false); this.turnTo(0, true); }
  block() { return new Seq(this.items.map(([s, d, up]) => new Arc(s, d, up ? UP : undefined))); }
}

function runCmds(t, cmds, down0 = false) {
  let down = down0;
  for (const c of cmds) {
    if (c[0] === "down") down = true;
    else if (c[0] === "up") down = false;
    else if (c[0] === "line") t.lineTo(t.x + c[1], t.y + c[2], down);
    else if (c[0] === "arc") {
      const [, r, sweep, start] = c;
      // current point is at angle "start" from the centre; tangent = start ± 90°
      const tan0 = start + (sweep > 0 ? Math.PI / 2 : -Math.PI / 2);
      t.arcTan(r, tan0, sweep, down);
    } else if (c[0] === "bulge") {
      const [, dx, dy, th] = c;
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-12) continue;
      if (Math.abs(th) < 1e-9) { t.lineTo(t.x + dx, t.y + dy, down); continue; }
      const r = chord / (2 * Math.sin(Math.abs(th) / 2));
      t.arcTan(r, Math.atan2(dy, dx) - th / 2, th, down);
    }
  }
}

// ---- extra glyphs in the same style (font units, cap height 20) ------------------------------------
// ß: left stem from the baseline up to a rounded top, then down-right to the waist and a lower bowl to the right
const EXTRA = {
  0xdf: { adv: 15, cmds: [["up"], ["line", 1, 1], ["down"], ["line", 0, 15], ["arc", 3, -Math.PI, Math.PI / 2],
    ["bulge", 0, -5, 0], ["bulge", 5, 0, 0], ["bulge", 0, -4, -2.2], ["line", -5, 0]] },
};

// ---- accents (combining marks, drawn after the base letter, zero advance) ----------------------------
const DOT = (x) => [["up"], ["line", x - 1, 1], ["down"], ["arc", 1, TAU, 0]];
const MARKS = {
  "\u0308": { cmds: [...DOT(0), ["up"], ["line", 5, -1], ...DOT(0)] },                  // ¨  dots at x 0 and 7
  "\u0301": { cmds: [["up"], ["down"], ["line", 3, 5]] },                               // ´
  "\u0300": { cmds: [["up"], ["line", 0, 5], ["down"], ["line", 3, -5]] },              // grave
  "\u0302": { cmds: [["up"], ["down"], ["line", 3.5, 4.5], ["line", 3.5, -4.5]] },      // ^
  "\u0303": { cmds: [["up"], ["line", 0, 1], ["down"], ["bulge", 3.5, 2, -0.6], ["bulge", 3.5, -2, 0.6]] }, // ~
  "\u030a": { cmds: [["up"], ["line", 2.2, 2.2], ["down"], ["arc", 2.2, TAU, 0]] },     // ring
  "\u0327": { below: true, cmds: [["up"], ["down"], ["bulge", 1.5, -2, -0.9], ["bulge", -2.5, -2.5, -1.3]] }, // cedilla
};

const ALIAS = {
  "\u00b0": 127, "\u00b1": 128, "\u00d8": 129, "\u00f8": 129,
  "\u2212": 45, "\u2013": 45, "\u2014": 45, "\u00a0": 32, "\u00df": 0xdf,
};

const FONT = parseShp(SHP_ISO3098B);
const cache = new Map();

/** glyph in font units: { block, adv, ink } ; dotless drops the dot of i / j */
export function glyph(code, dotless = false) {
  const key = code + (dotless ? "'" : "");
  if (cache.has(key)) return cache.get(key);
  const g = FONT.glyphs.get(code) || EXTRA[code];
  const t = new Turtle();
  let adv;
  if (!g) { // unknown character: a small box
    runCmds(t, [["up"], ["line", 2, 1], ["down"], ["line", 0, 13], ["line", 10, 0], ["line", 0, -13], ["line", -10, 0]]);
    adv = 16;
  } else {
    runCmds(t, dotless ? dropDot(g.cmds) : g.cmds);
    adv = g.adv ?? t.x;
  }
  t.end(adv);
  const res = { items: t.items, block: blockOf(t.items), adv, ink: t.ink };
  cache.set(key, res);
  return res;
}

/** i / j: remove pen-down strokes that lie entirely above the x-height (the dot) */
function dropDot(cmds) {
  const out = [];
  let y = 0, down = false, stroke = [], lo = Infinity;
  const flush = () => { if (stroke.length && lo <= 14.5) out.push(...stroke); stroke = []; lo = Infinity; };
  for (const c of cmds) {
    if (c[0] === "up" || c[0] === "down") {
      if (down && c[0] === "up") flush();
      down = c[0] === "down";
      (down ? stroke : out).push(c);
      continue;
    }
    if (down) { stroke.push(c); lo = Math.min(lo, y); }
    else out.push(c);
    if (c[0] === "line" || c[0] === "bulge") y += c[2];
  }
  if (down) flush();
  return out;
}

const itemsOf = (block) => { const out = []; for (const [s, d, ex] of block.arcs()) out.push([s, d, !!(ex && ex.width === 0)]); return out; };
const blockOf = (items) => new Seq(items.map(([s, d, up]) => new Arc(s, d, up ? UP : undefined)));

function union(ink, b, dx, dy) {
  if (!b) return ink;
  const q = { xMin: b.xMin + dx, xMax: b.xMax + dx, yMin: b.yMin + dy, yMax: b.yMax + dy };
  if (!ink) return q;
  return { xMin: Math.min(ink.xMin, q.xMin), xMax: Math.max(ink.xMax, q.xMax), yMin: Math.min(ink.yMin, q.yMin), yMax: Math.max(ink.yMax, q.yMax) };
}

/** one line in font units → { items, width, ink } (items start at x = 0, heading 0) */
function layoutLine(str, tracking) {
  const chars = [...String(str).normalize("NFD")];
  const t = new Turtle();
  let x = 0, ink = null, n = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const marks = [];
    while (i + 1 < chars.length && MARKS[chars[i + 1]]) marks.push(chars[++i]);
    let code = ALIAS[ch] ?? ch.codePointAt(0);
    if (code === 9) code = 32;
    const dotless = (ch === "i" || ch === "j") && marks.some((m) => !MARKS[m].below);
    const g = glyph(code, dotless);
    t.lineTo(x, 0, false);
    t.items.push(...g.items);
    t.x = x + g.adv; t.y = 0; t.h = 0;
    ink = union(ink, g.ink, x, 0);
    for (const m of marks) {
      const mk = MARKS[m];
      const u = new Turtle();
      runCmds(u, mk.cmds);
      const mb = u.ink;
      const cx = g.ink ? (g.ink.xMin + g.ink.xMax) / 2 : g.adv / 2;
      const dx = cx - (mb ? (mb.xMin + mb.xMax) / 2 : 0);
      const dy = mk.below ? Math.min(g.ink ? g.ink.yMin : 0, 0) - 1.5 - (mb ? mb.yMax : 0)
        : (g.ink ? g.ink.yMax : 14) + 2.5 - (mb ? mb.yMin : 0);
      // from the glyph end (adv, 0): pen-up to the mark, draw it, pen-up back to (adv, 0), heading 0
      const v = new Turtle();
      v.x = g.adv;
      v.lineTo(dx, dy, false);
      v.turnTo(0, true); // the mark is drawn in its own frame, heading 0
      v.items.push(...u.items);
      v.x = u.x + dx; v.y = u.y + dy; v.h = u.h;
      v.end(g.adv);
      t.items.push(...v.items);
      ink = union(ink, mb, x + dx, dy);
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

/** laid-out text in font units, including alignment shifts: { items, ink, width } */
function layout(str, o) {
  const k = o.height / 20;
  const lines = String(str).split("\n").map((s) => layoutLine(s, o.tracking / k));
  const width = Math.max(0, ...lines.map((l) => l.width));
  const lh = o.lineSpacing * 20;
  const t = new Turtle();
  let ink = null;
  lines.forEach((lay, li) => {
    const dx = o.align === "center" ? -lay.width / 2 : o.align === "right" ? -lay.width : 0;
    const dy = -li * lh;
    t.lineTo(dx, dy, false);
    t.turnTo(0, true); // glyphs are drawn in their own frame, heading 0
    t.items.push(...lay.items);
    t.x = dx + lay.width; t.y = dy; t.h = 0;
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
 *             lineSpacing = 1.8, tracking = 0 }) → Block (ISO 3098/1 Lettering B, single stroke).
 * height = cap height in mm; tracking = extra space between characters in mm; "\n" starts a new line.
 * Accents: "ä" etc. may be typed directly (NFD combining marks are centred over the letter).
 */
export function text(str, opts) {
  const o = optsOf(opts);
  return new Scale(blockOf(layout(str, o).items), o.height / 20);
}

/** measureText(str, opts) → { width, height, xMin, xMax, yMin, yMax } in mm, in the frame of text(str, opts) */
export function measureText(str, opts) {
  const o = optsOf(opts);
  const L = layout(str, o), k = o.height / 20;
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
  let a = Math.atan2(dy, dx);
  const side = offset < 0 ? -1 : 1, off = Math.abs(offset);
  const parts = [];
  const put = (x, y, th, b) => parts.push(placeAt(x, y, th, b));
  // local frame: origin p0, x along p0 → p1, y to the left
  const c = Math.cos(a), s = Math.sin(a);
  const P = (x, y) => [p0[0] + x * c - y * s, p0[1] + x * s + y * c];
  const segUp = (len) => new Seq([new Arc(len, 0)]);
  for (const x of [0, L]) {
    const [ex, ey] = P(x, side * extGap);
    put(ex, ey, a + side * Math.PI / 2, segUp(off - extGap + extOver));
  }
  const [ax, ay] = P(0, side * off);
  // dimension line + open arrowheads (tips at both ends, pointing outward)
  const line = new Turtle();
  for (const w of [1, -1]) { line.lineTo(arrowL, (w * arrowW) / 2, true); line.lineTo(0, 0, false); }
  line.turnTo(0, true);
  line.lineTo(L, 0, true);
  for (const w of [1, -1]) { line.lineTo(L - arrowL, (w * arrowW) / 2, true); line.lineTo(L, 0, false); }
  put(ax, ay, a, line.block());
  if (label == null) label = L.toFixed(decimals) + unit;
  let ta = a;
  if (Math.cos(a) < -1e-9 || (Math.abs(Math.cos(a)) < 1e-9 && Math.sin(a) < 0)) ta = a + Math.PI; // read from below / right
  const tb = text(String(label), { height: textHeight, align: "center" });
  const [mx, my] = P(L / 2, side * off + (side > 0 ? 0.35 * textHeight : -1.35 * textHeight) * (Math.abs(ta - a) > 1 ? -1 : 1));
  put(mx, my, ta, tb);
  return new Seq(parts);
}

function placeAt(x, y, th, b) {
  // pen-up travel from the origin to (x, y, th), then b, then leave the pen there (each part starts from the origin)
  return placeat([x, y, th], b);
}

/** v108m: app-only example (registered by drawing_anyui_main.js, not in the ESP32 flash). Not in the Gallery. */
export const FONT_EXAMPLES = {
  "Examples/isoText": "// Examples/isoText (v108m): ISO 3098/1 Lettering B text for 2D previews and dimensions.\n// load(\"font\") is app-only. text(str, {height, align, valign, lineSpacing, tracking}) returns a block;\n// accents can be typed directly (normalize NFD), plus ° ± Ø ø ß. dim(p0, p1, label?, opts) draws a dimension.\nconst { seq, seg, placeat } = await load(\"blocks\");\nconst { text, dim } = await load(\"font\");\n\nconst rect = (w, h) => seq(seg(w, 0), seg(0, Math.PI / 2), seg(h, 0), seg(0, Math.PI / 2), seg(w, 0), seg(0, Math.PI / 2), seg(h, 0), seg(0, Math.PI / 2));\nconst circle = (r) => placeat([r, 0, Math.PI / 2], seg(2 * Math.PI * r, 2 * Math.PI));\n\nreturn {\n  name: \"isoText\",\n  render2D: (ui) => {\n    ui.show(text(\"ABCDEFGHIJKLMNOPQRSTUVWXYZ\", { height: 6 }), { at: [0, 60], stroke: \"ink\" });\n    ui.show(text(\"abcdefghijklmnopqrstuvwxyz  0123456789\", { height: 6 }), { at: [0, 48], stroke: \"ink\" });\n    ui.show(text(\"!\\\"#$%&'()*+,-./:;<=>?@[\\\\]^_`{|}~\", { height: 6 }), { at: [0, 36], stroke: \"ink\" });\n    ui.show(text(\"Ø12.5 ±0.1   45°\", { height: 6 }), { at: [0, 24], stroke: \"ink\" });\n    ui.show(text(\"ÄÖÜ äöü ß  café naïve Ångström señor\", { height: 6 }), { at: [0, 12], stroke: \"ink\" });\n    // dimensioned rectangle 60 x 30 and circle Ø24\n    ui.show(rect(60, 30), { at: [0, -35], stroke: \"ink\" });\n    ui.show(dim([0, -35], [60, -35], undefined, { offset: -8 }), { stroke: \"ink\" });\n    ui.show(dim([60, -35], [60, -5]), { stroke: \"ink\" });\n    ui.show(circle(12), { at: [100, -20], stroke: \"ink\" });\n    ui.show(dim([88, -20], [112, -20], \"Ø24\", { offset: 20 }), { stroke: \"ink\" });\n    ui.show(text(\"ISO 3098/1 Lettering B\", { height: 4, align: \"center\" }), { at: [60, -52], stroke: \"ink\" });\n  },\n};\n",
};
