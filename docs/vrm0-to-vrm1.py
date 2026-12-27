#!/usr/bin/env python3
"""VRM 0.x → VRM 1.0 迁移（2026-12-27）。用法：python3 vrm0-to-vrm1.py [SRC] [OUT]
映射：VRM→VRMC_vrm(specVersion 1.0)；humanoid humanBones 数组→字典(剥 0.x 附加字段)；
blendShapeMaster→expressions（presetName 映射 joy→happy/sorrow→sad/fun→relaxed/a→aa/i→ih/
u→ou/e→ee/o→oh/blinkL→blinkLeft/blinkR→blinkRight，未知→custom）；binds(mesh,index,w0-100)
→morphTargetBinds(node,index,w0-1)；lookAtTypeName Bone/BlendShape→lookAt.type bone/
expression（xRange/yRange 度→弧度）；secondaryAnimation→VRMC_springBone（stiffiness→
stiffness，colliderGroups 展平为 colliders+索引）；meta 0.x→1.0（CC0→creditNotation
unnecessary/modification allow/allowRedistribution true；commercialUssageName Allow→
personalProfit）。简化：materialValues 贴图色绑不迁移（仅影响表情染色，morph 表情不受影响）。
"""
import struct, json, sys, math, os

SRC = sys.argv[1] if len(sys.argv) > 1 else '/home/climbing/.hermes/cache/documents/files/dark-oil-old.vrm'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/tmp/vrm1/shino_vrm1.vrm'

d = open(SRC, 'rb').read()
ln = struct.unpack('<I', d[12:16])[0]
g = json.loads(d[20:20+ln])
boff = 20 + ln
blen = struct.unpack('<I', d[boff:boff+4])[0]
bind = d[boff+8:boff+8+blen]

vrm0 = g['extensions'].pop('VRM')  # 纯 1.0：0.x 壳退役（2026-12-27 用户令「转成 1.0」）
nodes = g.get('nodes', [])

def node_of_mesh(m):
    for i, n in enumerate(nodes):
        if n.get('mesh') == m:
            return i
    return 0

human_bones = {b['bone']: {'node': b['node']} for b in vrm0.get('humanoid', {}).get('humanBones', []) if 'node' in b}

PRESET = {
    'joy': 'happy', 'angry': 'angry', 'sorrow': 'sad', 'fun': 'relaxed',
    'surprised': 'surprised', 'blink': 'blink', 'blinkl': 'blinkLeft', 'blinkr': 'blinkRight',
    'a': 'aa', 'i': 'ih', 'u': 'ou', 'e': 'ee', 'o': 'oh',
    'lookup': 'lookUp', 'lookdown': 'lookDown', 'lookleft': 'lookLeft', 'lookright': 'lookRight',
}
presets, customs, skipped_mv = {}, {}, 0
for grp in vrm0.get('blendShapeMaster', {}).get('blendShapeGroups', []):
    name = grp.get('name', '') or 'expr'
    preset = (grp.get('presetName') or '').strip().lower()
    key = PRESET.get(preset) or PRESET.get(name.lower())
    entry = {
        'morphTargetBinds': [
            {'node': node_of_mesh(b['mesh']), 'index': b['index'], 'weight': b.get('weight', 100) / 100.0}
            for b in grp.get('binds', []) if 'mesh' in b and 'index' in b
        ],
        'isBinary': bool(grp.get('isBinary', False)),
    }
    skipped_mv += len(grp.get('materialValues', []))
    (presets if key else customs)[key or name] = entry

fp = vrm0.get('firstPerson', {}) or {}
deg = math.pi / 180
def conv_range(o):
    o = o or {}
    return {'curve': o.get('curve', [0, 0, 0, 1]), 'xRange': o.get('xRange', 90) * deg, 'yRange': o.get('yRange', 10) * deg}
lookat = {
    'offsetFromHeadBone': fp.get('firstPersonBoneOffset', [0, 0, 0]),
    'type': 'expression' if str(fp.get('lookAtTypeName') or 'Bone').lower().startswith('blend') else 'bone',
    'horizontalInner': conv_range(fp.get('lookAtHorizontalInner')),
    'horizontalOuter': conv_range(fp.get('lookAtHorizontalOuter')),
    'verticalDown': conv_range(fp.get('lookAtVerticalDown')),
    'verticalUp': conv_range(fp.get('lookAtVerticalUp')),
}
ann = []
for a in fp.get('meshAnnotations', []):
    flag = (a.get('firstPersonFlag') or 'Auto')
    t = {'Auto': 'auto', 'FirstPersonOnly': 'firstPersonOnly', 'ThirdPersonOnly': 'thirdPersonOnly'}.get(flag, 'auto')
    ann.append({'node': node_of_mesh(a['mesh']), 'type': t})

m0 = vrm0.get('meta', {}) or {}
lic = (m0.get('licenseName') or 'Other')
LIC = {
    'CC0': dict(allowRedistribution=True, creditNotation='unnecessary', modification='allow'),
    'CC_BY': dict(allowRedistribution=True, creditNotation='required', modification='allow'),
    'CC_BY_NC': dict(allowRedistribution=True, creditNotation='required', modification='allow'),
    'CC_BY_NC_ND': dict(allowRedistribution=True, creditNotation='required', modification='prohibited'),
    'CC_BY_ND': dict(allowRedistribution=True, creditNotation='required', modification='prohibited'),
    'Redistribution_Prohibited': dict(allowRedistribution=False, creditNotation='required', modification='prohibited'),
}
meta1 = {
    'name': m0.get('title', ''),
    'version': m0.get('version', ''),
    'authors': [a for a in [m0.get('author', '')] if a],
    'copyrightInformation': m0.get('contactInformation', ''),
    'licenseUrl': m0.get('otherLicenseUrl') or m0.get('otherPermissionUrl') or 'https://creativecommons.org/publicdomain/zero/1.0/',
    'avatarPermission': {'OnlyAuthor': 'onlyAuthor', 'OnlySeparatelyLicensedPerson': 'onlySeparatelyLicensedPerson'}.get(m0.get('allowedUserName'), 'everyone'),
    'allowExcessivelyViolentUsage': m0.get('violentUssageName') == 'Allow',
    'allowExcessivelySexualUsage': m0.get('sexualUssageName') == 'Allow',
    'commercialUsage': 'personalProfit' if m0.get('commercialUssageName') == 'Allow' else 'personalNonProfit',
    'allowRedistribution': LIC.get(lic, {}).get('allowRedistribution', True),
    'creditNotation': LIC.get(lic, {}).get('creditNotation', 'required'),
    'modification': LIC.get(lic, {}).get('modification', 'allow'),
    'otherLicenseUrl': m0.get('otherLicenseUrl', ''),
}
if isinstance(m0.get('texture'), int):
    meta1['thumbnailImage'] = m0['texture']

sa = vrm0.get('secondaryAnimation') or {}
colliders, grp2flat = [], {}
for gi, cg in enumerate(sa.get('colliderGroups', [])):
    idx = []
    for c in cg.get('colliders', []):
        colliders.append({'node': cg.get('node', 0), 'shape': {'sphere': {'offset': c.get('offset', [0, 0, 0]), 'radius': c.get('radius', 0)}}})
        idx.append(len(colliders) - 1)
    grp2flat[gi] = idx
springs = []
for bg in sa.get('boneGroups', []):
    joints = [{'node': n, 'hitRadius': bg.get('hitRadius', 0), 'stiffness': bg.get('stiffiness', 1),
               'gravityPower': bg.get('gravityPower', 0), 'gravityDir': bg.get('gravityDir', [0, -1, 0]),
               'dragForce': bg.get('dragForce', 0.4)} for n in bg.get('bones', [])]
    if joints:
        springs.append({'name': bg.get('comment') or 'spring', 'joints': joints,
                        'colliders': [i for x in bg.get('colliderGroups', []) for i in grp2flat.get(x, [])],
                        'center': bg.get('center', 0)})

# 按许可 URL 查询参数校准（VRoid 许可页以参数声明条款，比 licenseName 字段更准）
try:
    from urllib.parse import urlparse, parse_qs
    q = parse_qs(urlparse(meta1['licenseUrl']).query)
    if q.get('credit', [''])[0] == 'unnecessary':
        meta1['creditNotation'] = 'unnecessary'
    if q.get('modification', [''])[0] == 'allow':
        meta1['modification'] = 'allow'
    if q.get('redistribution', [''])[0] == 'allow':
        meta1['allowRedistribution'] = True
    if q.get('corporate_commercial_use', [''])[0] == 'allow':
        meta1['commercialUsage'] = 'corporation'
except Exception:
    pass

g['extensions']['VRMC_vrm'] = {
    'specVersion': '1.0',
    'meta': meta1,
    'humanoid': {'humanBones': human_bones},
    'firstPerson': {'meshAnnotations': ann},
    'lookAt': lookat,
    'expressions': {'preset': presets, 'custom': customs},
}
used = [x for x in g.get('extensionsUsed', []) if x != 'VRM'] + ['VRMC_vrm']
if springs:
    g['extensions']['VRMC_springBone'] = {'specVersion': '1.0', 'colliders': colliders, 'springs': springs}
    used.append('VRMC_springBone')
g['extensionsUsed'] = used
g.pop('extensionsRequired', None)  # 列 used 即合规；required 会让纯 glTF 查看器拒载

js = json.dumps(g, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
while len(js) % 4:
    js += b' '
os.makedirs(os.path.dirname(OUT), exist_ok=True)
out = b'glTF' + struct.pack('<II', 2, 12 + 8 + len(js) + 8 + len(bind)) + struct.pack('<I', len(js)) + b'JSON' + js + struct.pack('<I', len(bind)) + b'BIN\x00' + bind
open(OUT, 'wb').write(out)
print('== VRM 1.0 迁移完成 ==')
print('OUT:', OUT, len(out), 'bytes | extensions:', used, '| humanBones:', len(human_bones))
print('expressions preset:', sorted(presets.keys()))
print('expressions custom:', sorted(customs.keys()))
print('springs:', len(springs), '| colliders:', len(colliders), '| 跳过 materialValues:', skipped_mv)
print('meta:', json.dumps({k: meta1[k] for k in ('name', 'authors', 'licenseUrl', 'commercialUsage', 'creditNotation', 'modification', 'allowRedistribution')}, ensure_ascii=False))
