#!/usr/bin/env python3
"""Convert the open-source scripts into this project's schema-2 JSON.

Text is copied verbatim; only the container format changes. Run:

    python3 tools/import-open-scripts.py <zis-clone> <rookiecoder-clone>

where <zis-clone> is a checkout of github.com/ZisIsNotZis/murderMysteryGame and
<rookiecoder-clone> a checkout of github.com/Rookiecoder-jsjs/Murder-Mystery-Game.
Writes src/scripts/<id>.json and prints a size report.
"""
import json, os, re, sys, glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'src', 'scripts')
ZIS, RK = sys.argv[1], sys.argv[2]
ZIS_COMMIT = os.popen(f'git -C {ZIS} rev-parse HEAD').read().strip()
RK_COMMIT = os.popen(f'git -C {RK} rev-parse HEAD').read().strip()


def rd(*p):
    with open(os.path.join(*p), encoding='utf-8') as f:
        return f.read()


def section(md, start, end=None):
    """Text from the line starting with `start` up to (not incl.) the line starting with `end`."""
    i = md.index(start)
    j = md.index(end, i + len(start)) if end else len(md)
    return md[i:j].rstrip() + '\n'


def flow_phase(pid, label, kind, minutes, fast, **kw):
    d = {'id': pid, 'label': label, 'kind': kind, 'minutes': minutes, 'fastSeconds': fast}
    d.update(kw)
    return d


def write(obj):
    path = os.path.join(OUT, obj['id'] + '.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write('\n')
    return path


AGPL = 'AGPL-3.0'
AGPL_URL = 'https://www.gnu.org/licenses/agpl-3.0.html'

# =====================================================================
# 1. 《寿宴》 ZisIsNotZis/murderMysteryGame archive/shouyan-v1
# =====================================================================
def shouyan():
    base = os.path.join(ZIS, 'archive', 'shouyan-v1')
    host = rd(base, 'script', 'host-manual.md')
    cards = rd(base, 'script', 'clue-cards.md')
    spec = rd(base, 'spec.md')

    def quote_after(label):
        # the 照读 paragraph that follows a bold label line
        i = host.index(label)
        rest = host[i + len(label):].lstrip('：:\n')
        para = rest.split('\n\n')[0].strip()
        return para

    scene = quote_after('**场景框定（照读）**：')
    notice = section(host, '"情况当众说明白', '**契约宣读').strip()
    contract = quote_after('**契约宣读（照读，定式，不得改动）**：')
    accuse = re.search(r'\*\*⑥指认开场（照读）\*\*：(.+)', host).group(1).strip()
    truth_read = section(host, '"现在揭底。', '对照唱票').strip()
    m = re.search(r'### 收束（照读）\n\n(.+?)\n', host)
    closing = m.group(1).strip()
    review_script = section(host, '## 六、复盘揭示脚本', '## 七、指认与真相宣读').strip()
    reread = section(host, '## 八、重读增值引导').strip()
    rules = section(host, '**总规则**：', '**第一轮（16张）**').strip()
    rule_items = [l for l in rules.split('\n') if re.match(r'^\d\.', l)]

    # --- clue cards: "**N. 名称**（注）\n> 卡面：..." ---
    rounds = {1: [], 2: []}
    loc_ids = {'东厢': 'dongxiang', '正厅': 'zhengting', '后园': 'houyuan', '账房': 'zhangfang', '随身': 'suishen', '外院': 'waiyuan'}
    cur_round, cur_loc = None, None
    lines = cards.split('\n')
    k = 0
    pat = re.compile(r'^\*\*(\d+)\. (.+?)\*\*（(.+)）$')
    while k < len(lines):
        l = lines[k]
        if l.startswith('## 第一轮'): cur_round = 1
        if l.startswith('## 第二轮'): cur_round = 2
        mm = re.match(r'^### (\S+?)域', l)
        if mm: cur_loc = loc_ids[mm.group(1)]
        mm = pat.match(l)
        if mm:
            body = lines[k + 1]
            assert body.startswith('> 卡面：'), body
            rounds[cur_round].append({'n': int(mm.group(1)), 'title': mm.group(2), 'note': mm.group(3), 'text': body[len('> 卡面：'):], 'location': cur_loc})
            k += 1
        k += 1
    assert len(rounds[1]) == 16 and len(rounds[2]) == 16, (len(rounds[1]), len(rounds[2]))
    about = {'宗翰外间': ['zonghan'], '白医生药箱': ['bai'], '宗麒靴匣': ['zongqi'], '太太箱笼': ['yurru'], '账房夹壁': ['mutang'],
             '寿礼单存根': ['mutang'], '值房铺盖': ['mutang'], '廊下灯笼与浆糊': ['shuning'], '酒水账': ['zongqi'], '东厢空盅': ['bai']}
    incr = {'绸缎庄留条': ['zonghan'], '宗翰外间': ['zonghan'], '工具房细看': ['zonghan'], '恒昌对息帖': ['zonghan']}
    out_rounds = []
    for r in (1, 2):
        cl = []
        for c in rounds[r]:
            cl.append({'id': f'sy{c["n"]:02d}', 'location': c['location'], 'title': c['title'], 'text': c['text'], 'note': c['note'],
                       'about': about.get(c['title'], []), 'incriminates': incr.get(c['title'], [])})
        out_rounds.append({'round': r, 'clues': cl})

    # --- NPC lines for the DM (public answers only; host-only annotations stripped) ---
    npc = section(host, '### 老陈问答对照卡', '**禁答与改道**')
    npc_lines = []
    for l in npc.split('\n'):
        if l.startswith('### '):
            npc_lines.append('【' + l[4:].replace('问答对照卡', '') + '】')
        elif l.startswith('- 问'):
            l = re.sub(r'（[^（）]*(主持人注|M\d|K\d|S\d|D\d|双源|真话，到此|只说自己所见|真话，不断言|第二个人|半证)[^（）]*）', '', l)
            npc_lines.append(l)
    dm_brief = '\n'.join([
        '本局有两名NPC由主持人扮演：老陈、刘妈。NPC只说真话；只答所问，不主动补充；答话落在“谁、几点、在哪儿、看见什么”。',
        '问“几点没的/死了多久”：主持人答“仵作没来，谁也没个准数。”NPC答“我们下人，哪敢妄言，等仵作”。',
        '凡涉及具体物件细看（空盅、酒壶、工具房、箱笼、簿册），NPC一律答“要细看，走搜证”；台词本里没有的事，答“没瞧见”，不补情节。',
        '主持人不用“谋杀/下毒/凶手”等定性词（复述玩家的话除外）；不解读卡面：“卡面怎么说，就怎么算”。',
        '问NPC表态站队：“我只答问过的活计与事实，表态不在差事里。”',
        'NPC台词本（被问到时照此作答）：',
    ] + npc_lines)

    # --- characters ---
    books = {
        'zonghan': ('book-zonghan.md', '沈宗翰', '男', 33, '大少爷。长子，协掌沈记绸缎庄，寿宴总张罗。'),
        'yurru': ('book-yurru.md', '顾玉茹', '女', 31, '续弦太太。掌中馈，寿宴内务总管。'),
        'zongqi': ('book-zongqi.md', '沈宗麒', '男', 19, '二少爷。次子，在沪读书，回家贺寿。'),
        'shuning': ('book-shuning.md', '沈书宁', '女', 21, '二小姐。幼女，父亲最疼。'),
        'mutang': ('book-mutang.md', '周慕堂', '男', 46, '账房先生。外聘账房，掌进出账目，今晚理寿账。'),
        'bai': ('book-bai.md', '白慕韩', '男', 43, '白医生，西医。沈家多年好友兼家庭医生，赴寿宴。'),
    }
    # reveal-only secret lines from spec §四
    secrets = {}
    for cid, name in [('zonghan', '沈宗翰'), ('yurru', '顾玉茹'), ('zongqi', '沈宗麒'), ('shuning', '沈书宁'), ('mutang', '周慕堂'), ('bai', '白慕韩')]:
        mm = re.search(r'\*\*\d\. ' + name + r'.*?\n- 公开身份：.*?\n- 秘密：(.+?)\n', spec, re.S)
        secrets[cid] = mm.group(1).strip()
    chars = []
    for cid, (fn, name, g, age, card) in books.items():
        md = rd(base, 'script', fn)
        chars.append({'id': cid, 'name': name, 'gender': g, 'age': age, 'card': card, 'isMurderer': cid == 'zonghan',
                      'book': [{'title': '角色本', 'md': md, 'unlock': 1}], 'objectives': [], 'revealSecret': secrets[cid]})

    intro = '\n\n'.join([scene, notice, contract])
    flow = [
        flow_phase('read', '开场与阅读', 'read', 30, 60, unlock=1,
                   dm=[scene, notice, contract, '宣读完毕，请各自阅读角色本：公开背景、个人秘密、独家线索、个人时间线都在本子里。读本期间无交流，读完点“读完了”。']),
        flow_phase('intro', '自我介绍', 'intro', 20, 150, turnSeconds=180, turnFast=40,
                   dm=['自我介绍：每人约3分钟——身份、与老爷的关系、昨日行踪。全部真话；行踪陈述是必答题，午后行踪照本念全。']),
        flow_phase('search1', '第一轮搜证', 'search', 20, 75, round=1, searches=2,
                   dm=['第一轮搜证：16张线索卡分在东厢、正厅、后园、账房四域，各4张。'] + rule_items[1:4] + ['每人本轮可抽 2 张：点一个域即在该域抽一张。']),
        flow_phase('discuss1', '第一轮讨论', 'discuss', 25, 90,
                   dm=['第一轮讨论。公共时间线板由你们自己写；“死亡时段”一格留空，谁主张谁填。主持人只答事实问询；老陈、刘妈的问询随时开放、当众进行——在公聊里 @DM 提问即可。']),
        flow_phase('search2', '第二轮搜证', 'search', 20, 75, round=2, searches=2, targeted=True,
                   dm=['第二轮搜证：16张分在东厢4、随身5、后园3、外院4。'] + rule_items[4:5] + ['每人本轮 2 次：点一个域后，可以随机抽，也可以定向细看其中某一点。']),
        flow_phase('vote', '指认', 'vote', 15, 90,
                   dm=[accuse],
                   privateDm={'shuning': '（主持人低声）你的两回叩门与两次撞见，都交代全了吗？', 'zongqi': '（主持人低声）该问的那句，问了没有？'}),
    ]
    obj = {
        'schema': 2, 'id': 'shouyan', 'title': '寿宴', 'players': 6, 'theme': '民国家宅', 'genre': '本格推理 · 全员真话',
        'duration': '150–180分钟', 'durationMinutes': [150, 180], 'mode': 'whodunit',
        'premise': '民国十二年秋，北平城南沈宅。老爷五十八岁寿辰当夜被发现死在书房——这一局从头到尾，没有一个人说谎。',
        'intro': intro,
        'victim': {'name': '沈敬山', 'desc': '沈宅老爷，“沈记”绸缎庄东家，昨日五十八岁寿辰。'},
        'source': {'title': '寿宴', 'author': 'ZisIsNotZis', 'repo': 'ZisIsNotZis/murderMysteryGame', 'url': 'https://github.com/ZisIsNotZis/murderMysteryGame/tree/main/archive/shouyan-v1',
                   'path': 'archive/shouyan-v1/', 'commit': ZIS_COMMIT, 'license': AGPL, 'licenseUrl': AGPL_URL,
                   'notes': '角色本、线索卡、主持人手册与 spec.md 原文照搬；© 2026 ZisIsNotZis。未使用原仓库 logo。'},
        'docs': [],
        'flow': flow,
        'search': {'autoPublic': True, 'releaseLeftover': False},
        'locations': [{'id': v, 'name': k} for k, v in loc_ids.items()],
        'rounds': out_rounds, 'publicClues': [],
        'characters': chars,
        'dmBrief': dm_brief,
        'aiRules': [
            '本局契约：所有人都只说真话。你绝不能说任何假话；你的掩护只有省略、只答所问和把真话递到人家眼前。',
            '本子里要你暂缓或不主动提的事，可以不说；被直接问到而不想答时，可以说“这个我暂不回答”，但不能编造。',
            '不要说出你剧本里没有的事实，也不要替别人下结论。',
        ],
        'vote': {'title': '三问写票', 'questions': [
            {'id': 'when', 'q': '二问：死亡在何时？', 'type': 'text'},
            {'id': 'how', 'q': '三问：如何下的手？', 'type': 'text'}]},
        'answers': {'who': '沈宗翰', 'when': '官府复验文书在案：毙于当日午后未申之交，下午三点前后——发现是戌时半，中间隔着五个多小时。',
                    'how': section(truth_read, '第三问，手法五步', '动机一条线').strip()},
        'murderer': 'zonghan',
        'truth': truth_read,
        'solution': {'reasoning': closing},
        'review': [p for p in truth_read.split('\n') if p.strip()],
        'revealDocs': [
            {'title': '主持人手册（全文）', 'md': host},
            {'title': '线索卡卡面文案（两轮32张全量）', 'md': cards},
            {'title': '诡计规格书 spec.md（全文）', 'md': spec},
        ] + [{'title': f'角色本 · {c["name"]}', 'md': c['book'][0]['md']} for c in chars],
        'spoilerMarkers': ['下手的是沈宗翰', '毙于当日午后未申之交', '园丁”不是缺了席的第五人', '把浓汁注进多宝阁', '凶手：长子沈宗翰'],
    }
    return obj


# =====================================================================
# 2. 《第七次校样》 ZisIsNotZis/murderMysteryGame proof-seven
# =====================================================================
def proofseven():
    base = os.path.join(ZIS, 'proof-seven')
    ev = rd(base, 'evidence.md')
    st = rd(base, 'stations.md')
    wb = rd(base, 'workbook.md')
    svg = lambda n: rd(base, 'assets', n)

    def blocks(md, prefix):
        # split "## P01 标题" style sections
        parts = re.split(r'\n(?=## )', md)
        res = []
        for p in parts:
            mm = re.match(r'## (' + prefix + r'\d+) (.+)\n', p)
            if mm:
                res.append((mm.group(1), mm.group(2), p[mm.end():].strip()))
        return res

    img_re = re.compile(r'!\[([^\]]*)\]\(assets/([\w\-]+\.svg)\)')

    def with_svg(text):
        imgs = img_re.findall(text)
        return text, [{'alt': a, 'file': f, 'svg': svg(f)} for a, f in imgs]

    pub = []
    ev_head, ev_host = ev.split('## 主持人答复 这部分不发玩家')
    for pid, title, body in blocks(ev_head, 'P'):
        t, imgs = with_svg(body)
        c = {'id': pid.lower(), 'location': 'evidence', 'title': f'{pid} {title}', 'text': t, 'md': True, 'images': imgs}
        if pid in ('P10', 'P11', 'P17'): c['incriminates'] = ['liangyan']
        pub.append(c)
    wb_head, wb_host = wb.split('## 主持人顺序 这部分不发玩家')
    for qid, title, body in blocks(wb_head, 'Q'):
        t, imgs = with_svg(body.split('\n## 折页模型')[0])
        pub.append({'id': qid.lower(), 'location': 'pages', 'title': f'{qid} {title}', 'text': t, 'md': True, 'images': imgs})
    # stations: player parts only; 核验与回响 is host-only
    for sid, title, body in blocks(st, 'S'):
        player = body.split('**核验与回响。**')[0].strip()
        imgs = []
        if sid == 'S01':
            imgs = [{'alt': '分层卡甲', 'file': 'layer-a.svg', 'svg': svg('layer-a.svg')}, {'alt': '分层卡乙', 'file': 'layer-b.svg', 'svg': svg('layer-b.svg')}, {'alt': '分层卡丙', 'file': 'layer-c.svg', 'svg': svg('layer-c.svg')}]
        pub.append({'id': sid.lower(), 'location': 'stations', 'title': f'{sid} {title}', 'text': player, 'md': True, 'images': imgs})
    fold = '## 折页模型' + wb_head.split('## 折页模型')[1]

    people = [
        ('mengqing', 'meng-qing.md', '孟青', '男', 30, '七行印坊的排字工。'),
        ('shenzhou', 'shen-zhou.md', '沈舟', '男', 31, '校对。'),
        ('luqin', 'lu-qin.md', '陆芹', '女', 28, '插画译配者，作者江望的女儿。'),
        ('hanzhao', 'han-zhao.md', '韩照', '男', 30, '插画师。'),
        ('linqi', 'lin-qi.md', '林祈', '男', 33, '编辑。'),
        ('xuyou', 'xu-you.md', '许柚', '女', 29, '装订修复。'),
    ]
    rec = rd(base, 'recollection.md')
    r01 = '## R01' + rec.split('## R01', 1)[1]
    chars = []
    for cid, fn, name, g, age, card in people:
        book = [{'title': '角色本', 'md': rd(base, 'characters', fn), 'unlock': 1}]
        if cid == 'hanzhao':
            book.append({'title': '追加记忆 R01（可自己读、请同伴读、只听简述或跳过）', 'md': r01, 'unlock': 2})
        chars.append({'id': cid, 'name': name, 'gender': g, 'age': age, 'card': card, 'isMurderer': False, 'book': book, 'objectives': [], 'revealSecret': ''})

    host = rd(base, 'host-manual.md')
    opening = rd(base, 'opening.md')
    open_parts = [p.strip() for p in re.split(r'\n(?=## )', opening.split('\n', 2)[2]) if p.strip()]
    say = re.search(r'> “(.+?)”', host).group(1)
    ev_host_parts = {m.group(1): m.group(2).strip() for m in re.finditer(r'\*\*(.+?)\*\*：(.+)', ev_host)}
    dm_brief = '\n'.join([
        '本作是六人合作还原本：没有阻挠目标，不排名；可以直接公开本子、直接问当事人、随时联系 NPC，不考关键词、不限电话次数。',
        '可以联系的 NPC 由你扮演：江望（外城作者，电话）、冯煜（发行商）、顾霁（顾砚生的儿子）、罗师傅（医生）、快递员；他们只说自己亲历，没看见的答“待查”，不新增目击。',
        '江望关于作品会说：“我那时跑运输，她在学校住，回家那段坡路总认错。先画路，后来见到什么就加一点。我没想写谁怎么成功。那扇门她也有钥匙，不是客人来敲门。”他不知道今晚谁进后室、什么时候死。',
        '冯：' + ev_host_parts.get('冯', ''),
        '顾霁：' + ev_host_parts.get('顾霁', '').replace('，不被强迫立即谴责父亲或原谅梁', ''),
        '江望：' + ev_host_parts.get('江望', ''),
        '医生/警方：' + ev_host_parts.get('医生/警方', ''),
        '联系快递立即冻结，不演电话不通；电子版、临时勘误与暂不重刊均有效。',
    ])
    flow = [
        flow_phase('read', '读本', 'read', 15, 60, unlock=1,
                   dm=['欢迎来到《第七次校样》。这是六人合作还原与创作剧本：你们来旧印坊讨回一个名字。先读入场页（故事背景）与自己的角色本，约10—15分钟；互相递本合法，可以全公开。读完点“读完了”。']),
        flow_phase('opening', '开场', 'intro', 5, 60, turnSeconds=60, turnFast=25,
                   dm=['开场：请每人只说角色名和现在最想处理的一件事，不用轮流念完整时间线。', '“' + say + '”'] + open_parts),
        flow_phase('stations', '三个工作台', 'discuss', 60, 150, unlock=2, chatty=True,
                   dm=['三个工作台开放：纸层台（S01）、现场台（S02）、作品台（S03），可随时往返、并行；作者江望（S04）可以直接电话。证据 P01—P17、散页 Q01—Q08 与工作台说明都在“线索”里，开场即全部可查。有发现就在公聊里放进共同成果区；想问 NPC，@DM 即可。']),
        flow_phase('contact', '联系与核对', 'discuss', 15, 90,
                   dm=['联系与核对：冻结旧版、通知预览渠道、和江望确认署名与私人末页，把案情重建里还缺的环节标成“待查”或补齐。']),
        flow_phase('conclude', '共同结案', 'vote', 10, 75,
                   dm=['共同结案：每人写下你们的案情重建与作品决定。没有排名，不判输赢；写不出的环节可以写“待查”。']),
    ]
    suspects = [('mengqing', '孟青'), ('shenzhou', '沈舟'), ('luqin', '陆芹'), ('hanzhao', '韩照'), ('linqi', '林祈'), ('xuyou', '许柚'),
                ('liangyan', '梁晏'), ('fengyu', '冯煜'), ('guji', '顾霁'), ('luoshifu', '罗师傅'), ('kuaidi', '快递员')]
    obj = {
        'schema': 2, 'id': 'proofseven', 'title': '第七次校样', 'players': 6, 'theme': '旧印坊', 'genre': '合作还原 · 物证与情感',
        'duration': '90–120分钟', 'durationMinutes': [90, 120], 'mode': 'coop',
        'premise': '六人来到旧印坊追讨被侵占的作者署名，顾砚生却遇害。所有人在关键晚时段都有真实不在场证明，一张带他真批注的校样又似乎证明他当时还活着。',
        'intro': rd(base, 'player-guide.md'),
        'victim': {'name': '顾砚生', 'desc': '七行印坊旧主编。20:45被许柚发现倒在后室校对桌旁。'},
        'source': {'title': '第七次校样', 'author': 'ZisIsNotZis', 'repo': 'ZisIsNotZis/murderMysteryGame', 'url': 'https://github.com/ZisIsNotZis/murderMysteryGame/tree/main/proof-seven',
                   'path': 'proof-seven/', 'commit': ZIS_COMMIT, 'license': AGPL, 'licenseUrl': AGPL_URL,
                   'notes': '角色本、证据、散页、工作台、追加记忆、结局与主持人手册原文照搬；证据与散页用到的 SVG 描摹图随原仓库 AGPL-3.0 一同使用。© 2026 ZisIsNotZis。'},
        'docs': [{'title': '共享工作桌', 'md': rd(base, 'scene-board.md')}, {'title': '散页折页模型', 'md': fold}],
        'flow': flow,
        'search': {'autoPublic': True, 'releaseLeftover': True},
        'locations': [{'id': 'evidence', 'name': '证据目录'}, {'id': 'pages', 'name': '散页'}, {'id': 'stations', 'name': '工作台'}],
        'rounds': [], 'publicClues': pub,
        'characters': chars,
        'dmBrief': dm_brief,
        'aiRules': [
            '六人现在合作，没有秘密互害或阻挠目标，不排名。你的本子里的亲历可靠，可以直接公开、递给同伴、回答提问。',
            '你不知道今晚后室里发生了什么，除非你的本子或公开证据写了；不要编造证据里没有的事实，没把握的就说“待查”。',
        ],
        'vote': {'title': '共同结案', 'candidateLabel': '谁的行为连到致死攻击？',
                 'candidates': [{'id': i, 'name': n} for i, n in suspects],
                 'questions': [
                     {'id': 'window', 'q': '顾当面落笔（亲批会面）的时间范围，上下界各来自哪里？', 'type': 'text'},
                     {'id': 'pages', 'q': '作品台：正文四页（页3—6）依次是哪几张散页？', 'type': 'text'},
                     {'id': 'private', 'q': '私人末页的去向', 'type': 'choice', 'options': ['公开（作者与收件人都同意）', '另封', '仅寄给收件人', '双方暂不决定']},
                 ]},
        'answers': {'who': '梁晏', 'window': '20:28—20:30（完整字试印20:28；沈20:30已回前厅签R04）；P17另拍到20:30顾到前厅入口送授权的活人端点。',
                    'pages': '页3=Q07，页4=Q08，页5=Q04，页6=Q01（校门与十二级台阶→豆花窗与树→三楼猫→四楼门）。', 'private': '公开、另封、仅寄给收件人或暂不决定都有效，以作者与收件人本人意愿为准。'},
        'coop': {'pageOrder': ['q07', 'q08', 'q04', 'q01']},
        'murderer': 'liangyan', 'murdererCard': {'name': '梁晏', 'gender': '男', 'age': '', 'card': '发行协调'},
        'truth': rd(base, 'story-overview.md'),
        'solution': {'reasoning': section(host, '## 四 案件的准确解法', '## 五 人的理由').strip()},
        'review': [],
        'revealDocs': [
            {'title': '收页与结局', 'md': rd(base, 'endings.md')},
            {'title': '主持人手册（全文）', 'md': host},
            {'title': '事实与机制底稿 design.md', 'md': rd(base, 'design.md')},
            {'title': '证据与查询材料 evidence.md（全文，含主持人答复）', 'md': ev},
            {'title': '三个工作台（含核验与回响）', 'md': st},
            {'title': '散页与拼册工作台 workbook.md（全文，含主持人顺序）', 'md': wb},
            {'title': '韩照 追加记忆R01（含主持人说明）', 'md': rec},
            {'title': '开场样段', 'md': opening},
            {'title': '三分钟核心样段（含主持人答案）', 'md': rd(base, 'prototype.md')},
            {'title': '作品首页 README', 'md': rd(base, 'README.md')},
        ],
        'spoilerMarkers': ['可确认本故事的真凶为梁', '梁在开播前攻击并杀死顾', '梁20:31用现场棉装订带', '页3=Q07', '20:31梁在后室杀顾'],
    }
    return obj


# =====================================================================
# 3. Rookiecoder-jsjs/Murder-Mystery-Game built-in curated packs
# =====================================================================
RK_IDS = {
    'ad60c7e0-1f56-4fc3-bcaa-705910d03301': 'rk-yuye',
    'ad60c7e0-1f56-4fc3-bcaa-705910d03302': 'rk-bailu',
    'ad60c7e0-1f56-4fc3-bcaa-705910d03303': 'rk-wugang',
    'ad60c7e0-1f56-4fc3-bcaa-705910d03304': 'rk-huafang',
    'ad60c7e0-1f56-4fc3-bcaa-705910d03305': 'rk-chaoxi',
    'ad60c7e0-1f56-4fc3-bcaa-705910d03306': 'rk-fanchang',
}
FIELD_LABEL = [('public_identity', '公开身份'), ('public_introduction', '公开自我介绍'), ('self_knowledge', '你知道的事（仅你可见）'),
               ('secret', '秘密'), ('cover_story', '对外说法'), ('alibi', '不在场说法'), ('backstory', '背景'),
               ('relationship_with_victim', '与死者的关系'), ('motive', '动机'), ('objectives', '你的目标'), ('dialogue_style', '说话方式'), ('appearance', '外貌')]


def rk_flow(T):
    # minutes split across the rookiecoder 3-round quick flow; sums to T
    read = max(3, round(T * 0.1)); intro = max(3, round(T * 0.1)); vote = max(2, round(T * 0.08))
    search = max(2, round(T * 0.08))
    rest = T - read - intro - vote - 3 * search
    d = [rest // 3 + (1 if i < rest % 3 else 0) for i in range(3)]
    return [
        flow_phase('read', '阅读', 'read', read, 45, unlock=1, dm=['请阅读你的角色资料，读完点“读完了”。']),
        flow_phase('intro', '自我介绍', 'intro', intro, 120, turnSeconds=90, turnFast=40, dm=['请依次做自我介绍：说出公开身份、与死者的关系和今晚的经过。']),
        flow_phase('search1', '第一轮调查', 'search', search, 60, round=1, dm=['第一轮调查：点开一条可疑方向即可调查，得到的线索默认只有你自己能看到，可以选择公开。']),
        flow_phase('discuss1', '第一轮讨论', 'discuss', d[0], 75, dm=['第一轮讨论：互相盘问，对照线索。']),
        flow_phase('search2', '第二轮调查', 'search', search, 60, round=2, dm=['第二轮调查：新的方向出现了。部分线索要先查到前置线索才会出现。']),
        flow_phase('discuss2', '第二轮讨论', 'discuss', d[1], 75, dm=['第二轮讨论。']),
        flow_phase('search3', '第三轮调查', 'search', search, 60, round=3, dm=['第三轮调查：最后一批线索。']),
        flow_phase('discuss3', '终局讨论', 'discuss', d[2], 75, dm=['终局讨论：梳理证据链，准备指认。']),
        flow_phase('vote', '投票指认', 'vote', vote, 60, dm=['请投票指认真凶。投票后不可更改。']),
    ]


# gender/age per Rookiecoder character: from the 外貌 line where the script gives it, else assigned by name/role
RK_GENDER = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'rk-gender.json'), encoding='utf-8'))


def rk(path):
    d = json.load(open(path, encoding='utf-8'))
    a, meta = d['archive'], d['metadata']
    sid = RK_IDS[a['id']]
    case = a['case']
    chars = []
    for c in a['characters']:
        parts = []
        for f, lab in FIELD_LABEL:
            v = c.get(f)
            if not v: continue
            if isinstance(v, list): v = '\n'.join('- ' + x for x in v)
            parts.append(f'## {lab}\n\n{v}')
        gx = RK_GENDER.get(c['name'], ['', ''])
        chars.append({'id': c['id'], 'name': c['name'], 'gender': gx[0], 'age': gx[1], 'card': c['public_identity'], 'isMurderer': bool(c.get('is_killer')),
                      'intro': c.get('public_introduction', ''), 'book': [{'title': '角色资料', 'md': f'# {c["name"]}\n\n' + '\n\n'.join(parts), 'unlock': 1}],
                      'objectives': c.get('objectives', []), 'revealSecret': c.get('self_knowledge', ''), 'dialogueStyle': c.get('dialogue_style', '')})
    names = {c['id']: c['name'] for c in a['characters']}
    rounds = {}
    locs = []
    for cl in a['clues']:
        r = cl.get('discovery_round') or 1
        loc = 'lead-' + cl['id']
        locs.append({'id': loc, 'name': cl['lead']})
        about = [cid for cid, n in names.items() if n in cl['content']]
        rounds.setdefault(r, []).append({'id': cl['id'], 'location': loc, 'title': cl['lead'], 'text': cl['content'], 'type': cl.get('type', ''),
                                         'requires': cl.get('required_clue_id') or None, 'about': about,
                                         'incriminates': [case['true_killer']] if any(cl['id'] == e['clue_id'] for s in a['solution'] for e in s['evidence']) and case['true_killer'] in about else []})
    solution_md = '\n\n'.join(f'**{i + 1}. {s["conclusion"]}**\n' + '\n'.join(f'- {e["clue_id"]}：{e["quote"]}' for e in s['evidence']) for i, s in enumerate(a['solution']))
    T = int(meta.get('estimated_minutes') or 45)
    fl = rk_flow(T)
    assert sum(p['minutes'] for p in fl) == T, (sid, T)
    obj = {
        'schema': 2, 'id': sid, 'title': a['title'], 'players': len(chars), 'theme': a.get('topic', '').split('：')[0], 'genre': f'{a.get("topic", "").split("：")[0].replace(" · 入门推理", "").replace(" · 标准推理", "").replace(" · 进阶推理", "")} · {meta.get("difficulty", "")}',
        'duration': f'约{T}分钟', 'durationMinutes': [T, T], 'mode': 'whodunit',
        'premise': meta.get('summary', ''),
        'intro': f'{case["background"]}\n\n地点：{case["location"]}　时间：{case["time"]}',
        'victim': {'name': case['victim'], 'desc': f'{case["crime"]}。地点：{case["location"]}，{case["time"]}。'},
        'source': {'title': a['title'], 'author': f'Rookiecoder-jsjs（{meta.get("author", "")}）', 'repo': 'Rookiecoder-jsjs/Murder-Mystery-Game',
                   'url': f'https://github.com/Rookiecoder-jsjs/Murder-Mystery-Game/blob/main/backend/app/content/stories/{a["id"]}.json',
                   'path': f'backend/app/content/stories/{a["id"]}.json', 'commit': RK_COMMIT, 'license': 'AGPL-3.0-only', 'licenseUrl': AGPL_URL,
                   'topic': a.get('topic', ''), 'difficulty': meta.get('difficulty', ''),
                   'notes': f'原包许可元数据：{meta.get("license", "")}；内容版本 {meta.get("version")}。原包配图未导入。'},
        'docs': [],
        'flow': fl,
        'search': {'autoPublic': False, 'releaseLeftover': True},
        'locations': locs,
        'rounds': [{'round': r, 'clues': rounds[r]} for r in sorted(rounds)], 'publicClues': [],
        'characters': chars,
        'dmBrief': '',
        'aiRules': [],
        'vote': {'title': '投票指认', 'questions': []},
        'answers': {'who': names[case['true_killer']], 'motive': case.get('motive', '')},
        'murderer': case['true_killer'],
        'truth': a['story_content'],
        'solution': {'reasoning': solution_md},
        'review': [s['conclusion'] for s in a['solution']],
        'revealDocs': [{'title': '真相', 'md': a['story_content']}, {'title': '证据链', 'md': solution_md},
                       {'title': '案件信息', 'md': '\n'.join(f'- {k}：{v}' for k, v in case.items())}],
        'spoilerMarkers': [a['story_content'][:40]],
    }
    return obj


if __name__ == '__main__':
    objs = [shouyan(), proofseven()]
    for p in sorted(glob.glob(os.path.join(RK, 'backend', 'app', 'content', 'stories', 'ad60c7e0-*.json'))):
        objs.append(rk(p))
    for o in objs:
        write(o)
        mins = sum(p['minutes'] for p in o['flow'])
        print(f'{o["id"]:12s} {o["title"]:10s} players={o["players"]} phases={len(o["flow"])} timed={mins}min')
