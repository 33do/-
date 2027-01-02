#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""스포츠노트 공개용 — 5분 자동 스코어 갱신 스크립트 (GitHub Actions).

- 해외축구: ESPN 공개 scoreboard JSON(site.api.espn.com)에서 점수·경기 상태를 받아
  data.json의 MATCHES[].liveScore 에 반영한다 (AI 사용량 0).
- 국내 배구·농구: 무료 공개 JSON 엔드포인트가 없어 **미지원(정기 AI 갱신 유지)** —
  이 스크립트는 배구·농구 데이터를 건드리지 않는다.
- KST 기준 '지금 진행 중일 수 있는 시간대'(킥오프 5분 전 ~ 킥오프 + 150분)가 아니면
  네트워크 호출 없이 바로 exit 0 — 불필요한 Actions 실행을 줄인다.
- data.json 내용이 실제로 바뀔 때만 파일을 다시 쓴다(커밋·푸시는 워크플로가 diff 확인 후).

사용:
  python3 scripts/update_scores.py             # 갱신(바뀐 경우만 data.json 저장)
  python3 scripts/update_scores.py --dry-run   # 확인만, 저장 안 함
  python3 scripts/update_scores.py --force     # 시간대 무시하고 강제 확인
  python3 scripts/update_scores.py --now 2027-01-02T14:20:00Z --data data.json
"""
import argparse
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.request

KST = datetime.timezone(datetime.timedelta(hours=9))
ESPN_URL = 'https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/scoreboard'
USER_AGENT = 'SportsNoteScoreSync/1.0 (+https://33do.github.io/-/)'

# 우리 경기 id 접두사 → ESPN 리그 코드
LEAGUE_BY_PREFIX = {
    'epl': 'eng.1',
    'laliga': 'esp.1',
    'seriea': 'ita.1',
    'ligue1': 'fra.1',
    'bundesliga': 'ger.1',
}
# id 접두사가 낯설 때 league 문자열로 찾는 보조 표
LEAGUE_BY_TEXT = [
    ('EPL', 'eng.1'), ('프리미어', 'eng.1'),
    ('라리가', 'esp.1'),
    ('세리에', 'ita.1'),
    ('리그1', 'fra.1'), ('리그 1', 'fra.1'),
    ('분데스', 'ger.1'),
]

# 한국어 팀 이름 → ESPN 영문 이름/약칭 조각(소문자 부분일치)
TEAM_ALIASES = {
    '브라이턴': ['brighton'],
    '맨체스터 유나이티드': ['manchester united'], '맨유': ['manchester united'],
    '맨체스터 시티': ['manchester city'], '맨시티': ['manchester city'],
    '리버풀': ['liverpool'],
    '아스널': ['arsenal'], '아스날': ['arsenal'],
    '첼시': ['chelsea'],
    '토트넘': ['tottenham'], '토트넘 홋스퍼': ['tottenham'],
    '뉴캐슬': ['newcastle'],
    '애스턴 빌라': ['aston villa'],
    '웨스트햄': ['west ham'],
    '에버튼': ['everton'],
    '브렌트퍼드': ['brentford'],
    '크리스털 팰리스': ['crystal palace'], '팰리스': ['crystal palace'],
    '풀럼': ['fulham'],
    '노팅엄': ['nottingham'], '노팅엄 포레스트': ['nottingham'],
    '본머스': ['bournemouth'], 'AFC 본머스': ['bournemouth'],
    '울버햄프턴': ['wolves', 'wolverhampton'],
    '리즈': ['leeds'],
    '입스위치': ['ipswich'],
    '선덜랜드': ['sunderland'],
    '코번트리': ['coventry'],
    '헐 시티': ['hull'], '헐시티': ['hull'],
    '번리': ['burnley'],
    '레알 마드리드': ['real madrid'], '레알': ['real madrid'],
    '바르셀로나': ['barcelona'], '바르사': ['barcelona'],
    '아틀레티코 마드리드': ['atletico'], 'AT 마드리드': ['atletico'], 'ATM': ['atletico'],
    '아틀레틱 빌바오': ['athletic club', 'athletic bilbao'], '빌바오': ['athletic club', 'athletic bilbao'],
    '레알 소시에다드': ['real sociedad'], '소시에다드': ['real sociedad'],
    '비야레알': ['villarreal'],
    '베티스': ['betis'],
    '세비야': ['sevilla'],
    '발렌시아': ['valencia'],
    '지로나': ['girona'],
    '셀타 비고': ['celta'],
    '오사수나': ['osasuna'],
    '라요': ['rayo'], '라요 바예카노': ['rayo'],
    '레반테': ['levante'],
    '에스파뇰': ['espanyol'],
    '마요르카': ['mallorca'],
    '헤타페': ['getafe'],
    '알라베스': ['alaves'],
    '엘체': ['elche'],
    '오비에도': ['oviedo'],
    '인테르': ['inter'], '인터 밀란': ['inter'],
    'AC 밀란': ['milan'], '밀란': ['milan'],
    '유벤투스': ['juventus'],
    '나폴리': ['napoli'],
    'AS 로마': ['roma'], '로마': ['roma'],
    '라치오': ['lazio'],
    '아탈란타': ['atalanta'],
    '피오렌티나': ['fiorentina'],
    '토리노': ['torino'],
    '볼로냐': ['bologna'],
    '제노아': ['genoa'],
    '칼리아리': ['cagliari'],
    '우디네세': ['udinese'],
    '베로나': ['verona'],
    '코모': ['como'],
    '몬차': ['monza'],
    '레체': ['lecce'],
    '사수올로': ['sassuolo'],
    '파르마': ['parma'],
    '피사': ['pisa'],
    '크레모네세': ['cremonese'],
    '베네치아': ['venezia'],
    '프로시노네': ['frosinone'],
    '파리 생제르맹': ['paris saint-germain', 'psg'], 'PSG': ['paris saint-germain'],
    '마르세유': ['marseille'],
    '모나코': ['monaco'],
    '리옹': ['lyon'],
    '릴': ['lille'],
    '니스': ['nice'],
    '브레스트': ['brest'],
    '렌': ['rennais', 'rennes'],
    '트루아': ['troyes'],
    '툴루즈': ['toulouse'],
    '로리앙': ['lorient'],
    '오세르': ['auxerre'],
    '스트라스부르': ['strasbourg'],
    '낭트': ['nantes'],
    '랑스': ['lens'],
    '앙제': ['angers'],
    '르아브르': ['le havre'],
    '메스': ['metz'],
    '바이에른 뮌헨': ['bayern'], '뮌헨': ['bayern'],
    '도르트문트': ['dortmund'], 'Dortmund': ['dortmund'],
    '레버쿠젠': ['leverkusen'],
    '라이프치히': ['leipzig'],
    '프랑크푸르트': ['frankfurt'],
    '슈투트가르트': ['stuttgart'],
    '볼프스부르크': ['wolfsburg'],
    '묀헨글라트바흐': ['gladbach'],
    '브레멘': ['bremen'],
    '프라이부르크': ['freiburg'],
    '호펜하임': ['hoffenheim'],
    '마인츠': ['mainz'],
    '아우크스부르크': ['augsburg'],
    '우니온 베를린': ['union berlin'],
    '함부르크': ['hamburg'],
    '쾰른': ['koln', 'cologne'],
    '하이덴하임': ['heidenheim'],
    '장크트 파울리': ['st. pauli', 'st pauli'],
}


def q(v):
    """json.dumps 와 같은 compact 표현"""
    return json.dumps(v, ensure_ascii=False, separators=(',', ':'))


def dump_pretty(obj):
    """index 빌드 스크립트와 같은 data.json 포맷 — 최상위 키는 줄마다, 경기·결과는 한 줄에 하나씩."""
    parts = ['{']
    parts.append('"updatedAt":' + q(obj['updatedAt']) + ',')
    parts.append('"PROTO_ROUND":' + q(obj['PROTO_ROUND']) + ',')
    for key in ['MATCHES', 'ARCHIVE_MATCHES', 'RESULTS']:
        arr = obj[key]
        rows = ',\n'.join('  ' + q(x) for x in arr)
        comma = ',' if key != 'RESULTS' else ''
        parts.append('"%s":[\n%s\n]%s' % (key, rows, comma))
    parts.append('}')
    return '\n'.join(parts) + '\n'


def parse_now(s):
    if not s:
        return datetime.datetime.now(datetime.timezone.utc)
    t = s.strip()
    if t.endswith('Z'):
        t = t[:-1] + '+00:00'
    d = datetime.datetime.fromisoformat(t)
    if d.tzinfo is None:
        d = d.replace(tzinfo=KST)
    return d.astimezone(datetime.timezone.utc)


def kst_hhmm(dt):
    return dt.astimezone(KST).strftime('%H:%M')


# ---------------------------------------------------------------- 경기 시각
def match_clock(m):
    for src in (m.get('title'), m.get('heroTime')):
        hit = re.search(r'(\d{1,2}):(\d{2})', str(src or ''))
        if hit:
            return int(hit.group(1)), int(hit.group(2))
    return None


def match_start_utc(m):
    """id의 날짜(YYYYMMDD) + 표시 시계(HH:MM, KST)로 킥오프 시각(UTC)을 만든다 — index.html 의 matchKstStartMs 와 같은 규칙."""
    hit = re.search(r'-(\d{4})(\d{2})(\d{2})-', str(m.get('id') or ''))
    clk = match_clock(m)
    if not hit or not clk:
        return None
    y, mo, da = int(hit.group(1)), int(hit.group(2)), int(hit.group(3))
    try:
        return datetime.datetime(y, mo, da, clk[0], clk[1], tzinfo=KST).astimezone(datetime.timezone.utc)
    except ValueError:
        return None


def live_window(m):
    """진행 중일 수 있는 시간대 — 킥오프 5분 전 ~ 킥오프 + 150분 (축구는 연장·추가시간 포함 여유)."""
    st = match_start_utc(m)
    if not st:
        return None
    return st - datetime.timedelta(minutes=5), st + datetime.timedelta(minutes=150)


def espn_league_of(m):
    mid = str(m.get('id') or '')
    prefix = mid.split('-')[0].lower()
    if prefix in LEAGUE_BY_PREFIX:
        return LEAGUE_BY_PREFIX[prefix]
    lg = str(m.get('league') or '')
    for text, code in LEAGUE_BY_TEXT:
        if text.lower() in lg.lower():
            return code
    return None


# ---------------------------------------------------------------- ESPN 응답
def fetch_scoreboard(league):
    url = ESPN_URL.format(league=league)
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=20) as res:
        return json.loads(res.read().decode('utf-8'))


def event_utc(ev):
    s = str(ev.get('date') or '')
    if s.endswith('Z'):
        s = s[:-1] + '+00:00'
    try:
        return datetime.datetime.fromisoformat(s).astimezone(datetime.timezone.utc)
    except ValueError:
        return None


def event_team_hay(team):
    t = team or {}
    parts = [t.get('displayName'), t.get('shortDisplayName'), t.get('name'), t.get('location'),
             t.get('abbreviation'), t.get('nickname'), t.get('slug')]
    return ' | '.join(str(x) for x in parts if x).lower()


def team_matches(our_name, espn_team):
    name = str(our_name or '').strip()
    if not name:
        return False
    hay = event_team_hay(espn_team)
    aliases = TEAM_ALIASES.get(name) or TEAM_ALIASES.get(name.replace(' ', '')) or [name.lower()]
    for a in aliases:
        if a and a.lower() in hay:
            return True
    return False


def find_event(m, events):
    """킥오프 시각(±45분) + 팀 이름으로 ESPN 이벤트를 찾는다. 시각 후보가 하나뿐이면 이름이 낯설어도 그 경기로 본다."""
    st = match_start_utc(m)
    if not st:
        return None, '시각 파싱 실패'
    near = []
    for ev in events:
        et = event_utc(ev)
        if not et:
            continue
        if abs((et - st).total_seconds()) <= 45 * 60:
            near.append(ev)
    home_name = ((m.get('home') or {}).get('name')) or ''
    away_name = ((m.get('away') or {}).get('name')) or ''
    named = []
    for ev in near:
        comp = (ev.get('competitions') or [{}])[0]
        by_side = {}
        for c in comp.get('competitors', []) or []:
            by_side[c.get('homeAway')] = c.get('team')
        h_ok = team_matches(home_name, by_side.get('home'))
        a_ok = team_matches(away_name, by_side.get('away'))
        if h_ok and a_ok:
            named.append(ev)
    if len(named) == 1:
        return named[0], ''
    if len(named) > 1:
        return named[0], '동일 시각·이름 후보 여러 개 — 첫 번째 사용'
    if len(near) == 1:
        return near[0], '팀 이름 대조 없이 킥오프 시각만으로 매칭'
    if not near:
        return None, 'ESPN에 같은 시각 경기 없음'
    return None, '같은 시각 경기가 여러 개인데 팀 이름을 대조하지 못함'


def period_text(status, state_es):
    st = status or {}
    tp = st.get('type') or {}
    desc = str(tp.get('description') or '').lower()
    clock = str(st.get('displayClock') or '').replace("'", '′').strip()
    if state_es == 'post':
        return 'FT'
    if 'first' in desc:
        return ('전반 ' + clock).strip()
    if 'half' in desc and 'second' not in desc and 'extra' not in desc:
        return '하프타임'
    if 'second' in desc:
        return ('후반 ' + clock).strip()
    if 'extra' in desc:
        return ('연장 ' + clock).strip()
    if 'penal' in desc:
        return '승부차기'
    return clock or str(tp.get('detail') or '진행 중')


def build_live_score(ev, old_ls, now_utc):
    comp = (ev.get('competitions') or [{}])[0]
    status = comp.get('status') or ev.get('status') or {}
    tp = status.get('type') or {}
    state_es = str(tp.get('state') or '').lower()
    if state_es not in ('in', 'post'):
        return None, '아직 경기 전'
    sides = {}
    for c in comp.get('competitors', []) or []:
        sides[c.get('homeAway')] = c
    hc, ac = sides.get('home'), sides.get('away')
    if not hc or not ac:
        return None, '홈/원정 정보 없음'
    try:
        hs = int(hc.get('score'))
        as_ = int(ac.get('score'))
    except (TypeError, ValueError):
        return None, '점수 없음'
    if state_es == 'in':
        new = {
            'state': 'live',
            'updatedAt': kst_hhmm(now_utc),
            'homeScore': hs,
            'awayScore': as_,
            'period': period_text(status, state_es),
        }
    else:
        new = {
            'state': 'final',
            'updatedAt': '종료',
            'homeScore': hs,
            'awayScore': as_,
            'period': 'FT',
        }
    if isinstance(old_ls, dict) and old_ls.get('url'):
        new['url'] = old_ls['url']
    return new, ''


def main():
    ap = argparse.ArgumentParser(description='스포츠노트 공개용 5분 자동 스코어 갱신 (해외축구 = ESPN 공개 API)')
    ap.add_argument('--data', default=None, help='data.json 경로 (기본: 이 스크립트의 상위 폴더/data.json)')
    ap.add_argument('--dry-run', action='store_true', help='파일을 쓰지 않고 결과만 출력')
    ap.add_argument('--force', action='store_true', help='진행 시간대가 아니어도 ESPN 확인')
    ap.add_argument('--now', default=None, help='현재 시각 고정 (ISO, 예: 2027-01-02T14:20:00Z)')
    args = ap.parse_args()

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    data_path = args.data or os.path.join(root, 'data.json')
    now_utc = parse_now(args.now)
    now_kst = now_utc.astimezone(KST)
    print('[update_scores] now KST %s' % now_kst.strftime('%Y-%m-%d %H:%M:%S'))

    with open(data_path, encoding='utf-8') as f:
        text = f.read()
    data = json.loads(text)
    matches = data.get('MATCHES') or []

    football = [m for m in matches if m.get('tab') == 'football']
    if not football:
        print('[skip] 해외축구 경기 없음 — 변경 없음')
        return 0

    active = []
    for m in football:
        w = live_window(m)
        if not w:
            continue
        if w[0] <= now_utc <= w[1]:
            active.append(m)

    if not active and not args.force:
        print('[skip] 해외축구 진행 시간대 아님 (킥오프 -5분 ~ +150분 밖) — ESPN 호출 없이 종료')
        return 0

    # 이미 종료(liveScore.state == final)된 경기는 다시 볼 필요 없음
    todo = [m for m in active if not (isinstance(m.get('liveScore'), dict) and m['liveScore'].get('state') == 'final')]
    if args.force:
        todo = active or football[:1]
    if not todo and not args.force:
        print('[skip] 시간대에 들어온 경기 모두 이미 종료 처리됨 — ESPN 호출 없음')
        return 0

    by_league = {}
    for m in todo:
        lg = espn_league_of(m)
        if not lg:
            print('[warn] %s — ESPN 리그 코드를 알 수 없어 건너뜀 (league=%r)' % (m.get('id'), m.get('league')))
            continue
        by_league.setdefault(lg, []).append(m)

    if not by_league:
        print('[skip] 갱신할 해외축구 경기 없음 — 변경 없음')
        return 0

    changed = []
    for lg, ms in sorted(by_league.items()):
        try:
            board = fetch_scoreboard(lg)
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError) as e:
            print('[warn] ESPN %s 호출 실패: %s — 이번 회차는 건너뜀' % (lg, e))
            continue
        events = board.get('events') or []
        print('[espn] %s — %d경기 응답' % (lg, len(events)))
        for m in ms:
            ev, why = find_event(m, events)
            if not ev:
                print('  - %s: 매칭 실패 (%s)' % (m.get('id'), why))
                continue
            new_ls, why = build_live_score(ev, m.get('liveScore'), now_utc)
            if not new_ls:
                print('  - %s: %s' % (m.get('id'), why))
                continue
            old_ls = m.get('liveScore')
            if old_ls != new_ls:
                m['liveScore'] = new_ls
                changed.append((m.get('id'), old_ls, new_ls))
                print('  * %s: %s' % (m.get('id'), json.dumps(new_ls, ensure_ascii=False)))
            else:
                if why:
                    print('  = %s: 변동 없음 (%s)' % (m.get('id'), why))
                else:
                    print('  = %s: 변동 없음' % (m.get('id')))

    # 국내 배구·농구는 미지원 안내 (정기 AI 갱신 유지)
    others = [m for m in matches if m.get('tab') in ('volleyball', 'basketball')]
    if others:
        print('[미지원] 배구·농구 %d경기 — 무료 공개 JSON 없음(정기 AI 갱신 유지), 이 스크립트가 건드리지 않음' % len(others))

    if not changed:
        print('[done] 변경 없음 — data.json 그대로')
        return 0

    data['updatedAt'] = now_kst.replace(microsecond=0).isoformat()
    new_text = dump_pretty(data)
    if args.dry_run:
        print('[dry-run] 변경 %d건 — 파일은 쓰지 않음 (updatedAt %s)' % (len(changed), data['updatedAt']))
        return 0
    with open(data_path, 'w', encoding='utf-8') as f:
        f.write(new_text)
    print('[done] 변경 %d건 → %s 저장 (updatedAt %s)' % (len(changed), data_path, data['updatedAt']))
    return 0


if __name__ == '__main__':
    sys.exit(main())
