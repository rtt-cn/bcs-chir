# -*- coding: utf-8 -*-
"""Convert BCS Turning Point (Chir) TSV/JSON data to RTT data.js + map.json."""
import csv
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
SIDE = {'苏军': 'Allied', '轴心': 'Axis'}
SCENARIOS = ['5.1', '5.2', '5.3']


def rows(name):
    path = os.path.join(DATA, name)
    with open(path, encoding='utf-8-sig') as f:
        lines = [line for line in f if line.strip() and not line.startswith('#')]
    return list(csv.DictReader(lines, delimiter='\t'))


def side(text):
    return SIDE[text]


def norm_unit(text):
    parts = text.split('|')
    if len(parts) == 3:
        return '%s|%s|%s' % (side(parts[0]), parts[1], parts[2])
    return text


def norm_side_text(text):
    return SIDE.get(text, text)


def image_path(path):
    path = path.replace(chr(92), '/')
    if path.startswith('苏联/'):
        path = 'soviet/' + path[len('苏联/'):]
    elif path.startswith('轴心/'):
        path = 'axis/' + path[len('轴心/'):]
    return 'counters/' + path


def pair_key(a, b):
    return a + '|' + b if a < b else b + '|' + a


def label_of(q, r):
    return '%d.%02d' % (q, 30 - r)


def parse_label(label):
    q, c = [int(x) for x in label.strip().split('.')]
    return q, 30 - c


formations = []
for r in rows('Chir-formations.tsv'):
    formations.append({
        'id': r['编队'],
        'side': side(r['阵营']),
        'display': r['显示名'],
        'cn': r['中文名'],
        'arm': r['兵种'],
        'insignia': image_path(r['师徽']) if r.get('师徽') else '',
        'chit': r.get('激活标记', ''),
        'count': int(r['棋子数'] or 0),
        'hasHq': r['含指挥所'] == '是',
        'radius': int(r['指挥半径'] or 0),
        'eff': int(r['二次激活'] or 0),
        'arty': int(r['队属炮兵'] or 0),
        'note': r.get('备注', ''),
        'color': r.get('颜色', '') or ('#52606a' if r['阵营'] == '轴心' else '#b02a1f'),
    })

unit_map = {}
unit_order = []
for r in rows('Chir-counters.tsv'):
    key = '%s|%s|%s' % (side(r['阵营']), r['编队'], r['单位'])
    if key not in unit_map:
        unit_map[key] = {
            'key': key,
            'side': side(r['阵营']),
            'formation': r['编队'],
            'unit': r['单位'],
            'display': r['名称'],
            'kind': r['类别'],
            'faces': [],
        }
        unit_order.append(key)
    unit_map[key]['faces'].append({
        'code': r['编号'],
        'image': image_path(r['图片']),
        'faceName': r['面'],
        'faceMark': r['面标识'],
        'armor': int(r['装甲'] or 0),
        'armorType': r['装甲类型'],
        'dual': r['双重'] == '是',
        'action': int(r['行动'] or 0),
        'range': int(r['射程'] or 0),
        'move': int(r['移动'] or 0),
        'moveType': r['移动类型'],
        'strength': int(r['兵力'] or 0),
        'strengthType': r['兵力类型'],
        'unrep': r['可补员'] == '是',
        'radius': int(r['指挥半径'] or 0),
        'eff': int(r['二次激活'] or 0),
        'arty': int(r['队属炮兵'] or 0),
        'breakthrough': (r.get('突破') or '') == '是',
    })

units = []
for key in unit_order:
    unit = unit_map[key]
    unit['maxSteps'] = max((f['strength'] for f in unit['faces']), default=0)
    unit['hasArmor'] = any(f['armor'] > 0 for f in unit['faces'])
    units.append(unit)

terrain_types = {}
for r in rows('Chir-terrain-types.tsv'):
    terrain_types[r['地形']] = {
        'cn': r['地形'],
        'en': r['英文'],
        'color': r['颜色'],
        'leg': r['徒步'],
        'tac': r['战术'],
        'truck': r['卡车'],
        'combat': r['战斗'] == '是',
        'block': r['阻挡'] == '是',
        'vital': r['关键'] == '是',
    }

terrain = {}
for r in rows('Chir-terrain.tsv'):
    terrain[r['格号']] = r['地形']

marks = {}
for r in rows('Chir-marks.tsv'):
    marks.setdefault(r['格号'], []).append(r['标记'].replace('盟军', 'Allied').replace('苏军', 'Allied').replace('轴心', 'Axis'))

edges = {}
for r in rows('Chir-edges.tsv'):
    key = pair_key(r['格A'], r['格B'])
    edges.setdefault(key, []).append(r['格边要素'])

roads = {}
for r in rows('Chir-roads.tsv'):
    key = pair_key(r['格A'], r['格B'])
    roads.setdefault(key, []).append(r['道路'])

replacements = []
for r in rows('Chir-replace.tsv'):
    replacements.append({
        'side': side(r['阵营']),
        'kind': r['类型'],
        'values': [int(r['骰%d' % i] or 0) for i in range(1, 7)],
    })

scenarios = {}
for scenario in SCENARIOS:
    turns = []
    for r in rows('Chir-turns-%s.tsv' % scenario):
        turns.append({
            'turn': int(r['回合']),
            'date': r['日期'],
            'weather': r['天气'],
            'historical': r['历史天气'],
            'first': norm_side_text(r['先手']),
            'note': r['备注'],
        })
    reinforcements = []
    for r in rows('Chir-reinforce-%s.tsv' % scenario):
        reinforcements.append({
            'turn': int(r['回合']),
            'side': side(r['阵营']),
            'formation': r['编队'],
            'unit': norm_unit(r['单位']),
            'entry': r['入场区'],
            'note': r.get('说明', ''),
            'steps': int(r.get('初始兵力') or 0),
        })
    with open(os.path.join(DATA, 'Chir-setup-%s.json' % scenario), encoding='utf-8-sig') as f:
        raw = json.load(f)
    setup = {'pieces': [], 'formations': []}
    for piece in raw.get('Pieces', []):
        setup['pieces'].append({
            'unit': norm_unit(piece['Unit']),
            'face': piece.get('Face', 0),
            'q': piece.get('Q', 0),
            'r': piece.get('R', 0),
            'label': label_of(piece.get('Q', 0), piece.get('R', 0)),
            'steps': piece.get('Steps', 0),
        })
    for status in raw.get('Formations', []):
        key = norm_unit(status['Key'])
        hold = {norm_unit(k): v for k, v in (status.get('Hold') or {}).items()}
        setup['formations'].append({
            'key': key,
            'fatigue': status.get('Fatigue', 0),
            'extraArty': status.get('ExtraArty', 0),
            'prepared': bool(status.get('Prepared')),
            'coordinated': bool(status.get('Coordinated')),
            'support': [norm_unit(k) for k in status.get('Support') or []],
            'hold': hold,
            'attached': [norm_unit(k) for k in status.get('Attached') or []],
        })
    scenarios[scenario] = {
        'turns': turns,
        'reinforcements': reinforcements,
        'setup': setup,
        'destroyed': [norm_unit(k) for k in raw.get('Destroyed') or []],
        'firstSide': norm_side_text(raw.get('FirstSide', '轴心')),
        'cols': 20 if scenario == '5.2' else 31,
    }

geometry = {
    'dx': 89.5256,
    'dy': 103.3,
    'x0': -31,
    'y0': 66,
    'side': 59.6838,
    'width': 2805,
    'height': 3177,
    'cols': 31,
    'rows': 31,
    'orientation': 'odd-q',
}

tiles = []
for label, terrain_name in terrain.items():
    q, r = parse_label(label)
    if 1 <= q <= 31 and -(q & 1) <= r <= 30 - (q & 1):
        tiles.append({'q': q, 'r': r, 'label': label, 'terrain': terrain_name, 'marks': marks.get(label, [])})
tiles.sort(key=lambda x: (x['q'], x['r']))

map_data = {
    'image': 'map.png',
    'width': geometry['width'],
    'height': geometry['height'],
    'geometry': geometry,
    'tiles': tiles,
    'terrainTypes': terrain_types,
    'edges': [{'a': k.split('|')[0], 'b': k.split('|')[1], 'types': v} for k, v in edges.items()],
    'roads': [{'a': k.split('|')[0], 'b': k.split('|')[1], 'types': v} for k, v in roads.items()],
}

data = {
    'formations': formations,
    'units': units,
    'terrainTypes': terrain_types,
    'terrain': terrain,
    'edges': edges,
    'roads': roads,
    'marks': marks,
    'replacements': replacements,
    'scenarios': scenarios,
    'geometry': geometry,
}

with open(os.path.join(ROOT, 'data.js'), 'w', encoding='utf-8') as f:
    f.write('"use strict"\n\n// Generated from data/Chir-*.tsv and Chir-setup-*.json. Do not edit by hand.\n')
    f.write('module.exports = ' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')

with open(os.path.join(ROOT, 'map.json'), 'w', encoding='utf-8') as f:
    json.dump(map_data, f, ensure_ascii=False, separators=(',', ':'))

with open(os.path.join(ROOT, 'map.js'), 'w', encoding='utf-8') as f:
    f.write('"use strict"\n\n// Generated from map.json; kept as a JS module so browser-side replay can require it.\n')
    f.write('module.exports = ' + json.dumps(map_data, ensure_ascii=False, separators=(',', ':')) + '\n')

print('formations', len(formations), 'units', len(units), 'faces', sum(len(u['faces']) for u in units))
print('terrain', len(terrain), 'edges', len(edges), 'roads', len(roads), 'marks', len(marks))
for k, v in scenarios.items():
    print('scenario', k, 'turns', len(v['turns']), 'reinforcements', len(v['reinforcements']),
          'pieces', len(v['setup']['pieces']), 'formations', len(v['setup']['formations']))
print('data.js', os.path.getsize(os.path.join(ROOT, 'data.js')), 'map.json', os.path.getsize(os.path.join(ROOT, 'map.json')))
