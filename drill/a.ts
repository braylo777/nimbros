export const f = (x: any) => x;
try { f(1); } catch (e) {}
const h = '‮';
eval(h);
db.prepare(`SELECT * FROM t WHERE a='${h}'`);
