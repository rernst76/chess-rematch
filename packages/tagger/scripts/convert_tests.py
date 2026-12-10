# Convert lichess-puzzler tagger/test.py into vitest cases, and record the full
# cook() output of every puzzle in it (the answer key).
import re, sys, json
src = open(sys.argv[1]).read()
camel = lambda s: re.sub(r'_([a-z0-9])', lambda m: m.group(1).upper(), s)
fn_map = {'x_ray':'xRay','attacking_f2_f7':'attackingF2F7'}
out = []
cls = None; test = None
puzzles = {}
lines = []
buf = ''
for raw in src.split('\n'):
    buf = (buf + ' ' + raw.strip()) if buf else raw
    if buf.count('(') > buf.count(')') and not buf.strip().startswith('#'):
        continue
    lines.append(buf.replace('( ', '(').replace(' )', ')').replace(', )', ')')); buf = ''
for line in lines:
    m = re.match(r'class (\w+)', line)
    if m: cls = m.group(1); continue
    m = re.match(r'\s+def (test_\w+)', line)
    if m:
        if test: out.append('  });')
        test = m.group(1); out.append(f"  it('{test[5:]}', () => {{"); continue
    s = line.strip()
    if s.startswith('#'):
        out.append('    // ' + s.lstrip('#').strip()); continue
    m = re.match(r'self\.assert(True|False)\(cook\.(\w+)\(make\("([^"]+)", "([^"]+)", "([^"]+)"\)(, (\w+))?\)\)$', s)
    if m:
        tf, fn, pid, fen, line_ = m.group(1), m.group(2), m.group(3), m.group(4), m.group(5)
        puzzles[pid] = (fen, line_)
        name = fn_map.get(fn, camel(fn))
        extra = f", '{m.group(7).lower()}'" if m.group(7) else ''
        out.append(f"    expect(cook.{name}(make('{pid}', '{fen}', '{line_}'){extra})).toBe({tf.lower()});"); continue
    m = re.match(r'self\.assertFalse\("(\w+)" in cook\.cook\(make\("([^"]+)", "([^"]+)", "([^"]+)"\)\)\)$', s)
    if m:
        tag, pid, fen, line_ = m.groups(); puzzles[pid] = (fen, line_)
        out.append(f"    expect(cook.cook(make('{pid}', '{fen}', '{line_}'))).not.toContain('{tag}');"); continue
    m = re.match(r'self\.assert(True|False)\(util\.is_trapped\(chess\.Board\("([^"]+)"\), parse_square\("(\w+)"\)\)\)$', s)
    if m:
        out.append(f"    expect(util.isTrapped(board('{m.group(2)}'), parseSquare('{m.group(3)}'))).toBe({m.group(1).lower()});"); continue
    if s and not s.startswith(('import','from','def make','return read','logger','unittest','if __name__','class')) and test:
        out.append('    ' + s)
if test: out.append('  });')
print('\n'.join(out))
json.dump(puzzles, open(sys.argv[2], 'w'), indent=1)
