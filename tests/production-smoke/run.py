#!/usr/bin/env python3
"""Ride24 production contract checks. GET only; no reservations or writes."""
import argparse
import base64
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

WEB = 'https://ride24.pl'
API = 'https://zwyerdeuvyzgkgwglowr.supabase.co'
ROOT = Path(__file__).resolve().parents[2]
USER_AGENT = 'Mozilla/5.0 (compatible; Ride24-QA/1.0)'
RESULTS = []
COUNTS = {}

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

OPENER = urllib.request.build_opener(NoRedirect())

def report(name, status, detail=''):
    RESULTS.append({'name': name, 'status': status, 'detail': detail})
    print(f'{status:5} {name}: {detail}', flush=True)

def claims(token):
    try:
        part = token.split('.')[1]
        return json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))
    except (ValueError, IndexError, UnicodeError):
        return {}

def public_key():
    key = os.getenv('RIDE24_PUBLIC_KEY', '').strip()
    if not key:
        config = ROOT / 'assets/helper/supabaseConfig.js'
        if config.is_file():
            source = config.read_text(encoding='utf-8')
            m = re.search(r'\bconst\s+supabaseKey\s*=\s*[\"\']([^\"\']+)[\"\']', source)
            if m:
                key = m.group(1)
    if not key or not (key.startswith('sb_publishable_') or claims(key).get('role') == 'anon'):
        raise ValueError('Missing publishable/anon key; never supply a service-role or secret key.')
    return key

def get(url, params=None, key=None, token=None, count=False):
    if params:
        url += '?' + urllib.parse.urlencode(params)
    headers = {'User-Agent': USER_AGENT, 'Accept': 'application/json' if key else 'text/html'}
    if key:
        if urllib.parse.urlsplit(url).netloc != urllib.parse.urlsplit(API).netloc:
            raise ValueError('API destination not permitted')
        headers['apikey'] = key
        if token:
            headers['Authorization'] = 'Bearer ' + token
        elif claims(key).get('role') == 'anon':
            headers['Authorization'] = 'Bearer ' + key
        if count:
            headers['Prefer'] = 'count=exact'
    for _ in range(5):
        req = urllib.request.Request(url, headers=headers, method='GET')
        try:
            with OPENER.open(req, timeout=15) as res:
                return res.status, res.headers, res.read(2_000_000)
        except urllib.error.HTTPError as exc:
            location = exc.headers.get('Location')
            if not key and exc.code in (301,302,303,307,308) and location:
                next_url = urllib.parse.urljoin(url, location)
                parsed = urllib.parse.urlsplit(next_url)
                if parsed.scheme == 'https' and parsed.netloc in ('ride24.pl','www.ride24.pl'):
                    url = next_url
                    continue
            return exc.code, exc.headers, exc.read(100_000)
    raise ValueError('Too many same-site redirects')

def decoded(raw):
    try:
        return json.loads(raw)
    except (ValueError, UnicodeError):
        return None

def api(path, params, key, token=None, count=False):
    status, headers, body = get(API + '/rest/v1/' + path, params, key, token, count)
    return status, headers, decoded(body)

def allow(name, path, params, key, token=None, minimum=0, count_key=None):
    status, headers, data = api(path, params, key, token, bool(count_key))
    ok = status in (200, 206) and isinstance(data, list) and len(data) >= minimum
    detail = f'HTTP {status}; rows in sample={len(data)}' if isinstance(data, list) else f'HTTP {status}; invalid result'
    if count_key and ok:
        match = re.search(r'/(\d+)$', headers.get('Content-Range', ''))
        if match:
            COUNTS[count_key] = int(match.group(1))
            detail += f'; total={COUNTS[count_key]}'
        else:
            ok = False
            detail += '; exact count unavailable'
    report(name, 'PASS' if ok else 'FAIL', detail)
    return data if ok else []

def deny(name, path, params, key, token=None, pending=False):
    status, _, data = api(path, params, key, token)
    code = data.get('code') if isinstance(data, dict) else None
    if status in (401, 403) and code == '42501':
        report(name, 'PASS', f'HTTP {status}; permission denied')
    elif pending and status == 200:
        report(name, 'WARN', 'Legacy access still permitted; cutover not yet complete')
    else:
        report(name, 'FAIL', f'HTTP {status}; expected explicit permission denial')

def check(name, fn):
    try:
        fn()
    except (OSError, ValueError, TimeoutError) as exc:
        # Never print a URL, response body, account ID, or credential.
        report(name, 'FAIL', type(exc).__name__)

def page(path, marker):
    status, headers, raw = get(WEB + path)
    text = raw.decode('utf-8', errors='replace')
    ok = status == 200 and 'text/html' in headers.get('Content-Type','') and marker.lower() in text.lower()
    report('WEB ' + path, 'PASS' if ok else 'FAIL', f'HTTP {status}; expected page marker={ok}')

CAR_SELECT = ('*,seasonal_prices(season_type,start_month,end_month,public_price,active),'
              'rental_duration_discounts(min_days,max_days,discount_percent,active),'
              'partners!inner(id,company_name,active,account_status,currency,min_driver_age,max_driver_age,'
              'min_rental_days,seasonal_min_rental_days,seasonal_min_rental_months,min_booking_lead_hours,'
              'provider_type,api_enabled,partner_closed_days(month,day),partner_locations!inner(country,region,'
              'city,location_name,active,id,type,contact_required,extra_fee,extra_fee_amount,free_from_rental_days))')

def public_tests(key):
    for path, marker in [('/', 'Ride24'), ('/results.html','car_classes'), ('/klient.html','client_id'),
                         ('/partner-dashboard.html','partner_get_bookings'), ('/admin/','Ride24')]:
        check('WEB '+path, lambda p=path,m=marker: page(p,m))
    filters={'active':'eq.true','account_status':'eq.active','limit':1}
    check('Public partners', lambda: allow('Public partners','partners',{'select':'id,company_name,active,account_status',**filters},key,minimum=1,count_key='partners'))
    check('Public local search',lambda: allow('Public local search','car_classes',{'select':CAR_SELECT,'active':'eq.true','partners.active':'eq.true','partners.account_status':'eq.active','partners.partner_locations.active':'eq.true','partners.min_rental_days':'lte.7','limit':1},key,minimum=1,count_key='search_classes'))
    check('Public location rules',lambda: allow('Public location rules','partner_locations',{'select':'id,partner_id,country,partners!inner(id,active,account_status,provider_type,api_enabled,min_booking_lead_hours,min_rental_days,seasonal_min_rental_days,seasonal_min_rental_months)','active':'eq.true','partners.active':'eq.true','partners.account_status':'eq.active','limit':1},key,minimum=1,count_key='locations'))
    check('Public API partner metadata',lambda: allow('Public API partner metadata','partners',{'select':'id,provider_type,api_provider,api_enabled','provider_type':'eq.api','api_enabled':'eq.true',**filters},key,minimum=1,count_key='api_partners'))
    for col in ('agreement_snapshot','agreement_ip','api_settings'):
        check('Anonymous confidential column '+col,lambda c=col: deny('Anonymous confidential column '+c,'partners',{'select':c,'limit':0},key))
    check('Anonymous agreement endpoint',lambda: deny('Anonymous agreement endpoint','rpc/ride24_get_partner_private_agreement',{},key))

def role_test(key, role, strict_private):
    token=os.getenv('RIDE24_TEST_'+role.upper()+'_TOKEN','').strip()
    if not token:
        report('Authenticated '+role,'SKIP','No dedicated test access token configured')
        return
    if claims(token).get('role')!='authenticated':
        report('Authenticated '+role,'FAIL','Expected ordinary authenticated access token, not a service key')
        return
    status, _, raw=get(API+'/auth/v1/user', key=key,token=token)
    data=decoded(raw)
    uid=data.get('id') if isinstance(data,dict) else None
    if status!=200 or not isinstance(uid,str) or not re.fullmatch(r'[0-9a-fA-F-]{36}', uid):
        report('Authenticated '+role,'FAIL',f'Auth verification HTTP {status}')
        return
    status, _, profile=api('profiles',{'select':'id,role','id':'eq.'+uid,'limit':1},key,token)
    if status!=200 or not isinstance(profile,list) or len(profile)!=1 or profile[0].get('role')!=role:
        report('Authenticated '+role,'FAIL','Test account role mismatch')
        return
    report('Authenticated '+role,'PASS','Verified account and application role')
    allow(role+' public search','car_classes',{'select':CAR_SELECT,'active':'eq.true','partners.active':'eq.true','partners.account_status':'eq.active','partners.partner_locations.active':'eq.true','partners.min_rental_days':'lte.7','limit':1},key,token,minimum=1)
    if role=='client':
        allow('Client own bookings','bookings',{'select':'id,status','client_id':'eq.'+uid,'limit':1},key,token)
        public=allow('Client public partners','partners',{'select':'id','active':'eq.true','limit':1},key,token,minimum=1)
        if public: deny('Client private agreement RPC','rpc/ride24_get_partner_private_agreement',{'p_partner_id':public[0]['id']},key,token)
        for col in ('agreement_snapshot','agreement_ip','api_settings'):
            deny('Client legacy column '+col,'partners',{'select':col,'limit':0},key,token,pending=not strict_private)
    if role=='partner':
        own=allow('Partner own profile','partners',{'select':'id,company_name,account_status','user_id':'eq.'+uid,'limit':1},key,token,minimum=1)
        if own:
            status, _, result=api('rpc/ride24_get_partner_private_agreement',{},key,token)
            ok=status==200 and isinstance(result,dict) and result.get('partner_id')==own[0]['id']
            report('Partner own agreement RPC','PASS' if ok else 'FAIL',f'HTTP {status}; correct owner={ok}')
            other=allow('Partner unrelated public offer','partners',{'select':'id','active':'eq.true','id':'neq.'+own[0]['id'],'limit':1},key,token,minimum=1)
            if other: deny('Partner other agreement RPC','rpc/ride24_get_partner_private_agreement',{'p_partner_id':other[0]['id']},key,token)
            for col in ('agreement_snapshot','agreement_ip','api_settings'):
                deny('Partner legacy column '+col,'partners',{'select':col,'id':'neq.'+own[0]['id'],'limit':0},key,token,pending=not strict_private)
    if role=='admin':
        partners=allow('Admin partner list','partners',{'select':'id,company_name,account_status','limit':1},key,token,minimum=1)
        if partners:
            status,_,result=api('rpc/ride24_get_partner_private_agreement',{'p_partner_id':partners[0]['id']},key,token)
            ok=status==200 and isinstance(result,dict) and result.get('partner_id')==partners[0]['id']
            report('Admin agreement RPC','PASS' if ok else 'FAIL',f'HTTP {status}; correct partner={ok}')
        allow('Admin bookings','bookings',{'select':'id,status','limit':1},key,token)
        allow('Admin marketing','marketing_queue',{'select':'id','limit':1},key,token)

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--phase',choices=['before','after','standalone'],default='standalone')
    ap.add_argument('--baseline',type=Path,help='Optional prior JSON report')
    ap.add_argument('--report',type=Path,required=True,help='Local JSON report path; contains no credentials or private record contents')
    ap.add_argument('--require-auth',action='store_true',help='Missing dedicated account tokens fail the run')
    ap.add_argument('--require-private',action='store_true',help='Require closure of legacy authenticated column access')
    args=ap.parse_args()
    try: key=public_key()
    except ValueError as exc:
        report('Public key configuration','FAIL',str(exc)); key=None
    if key:
        public_tests(key)
        for role in ('client','partner','admin'):
            check('Authenticated '+role,lambda r=role:role_test(key,r,args.require_private))
    if args.require_auth and any(x['status']=='SKIP' for x in RESULTS):
        report('Required authenticated coverage','FAIL','One or more test tokens missing')
    if args.require_private and not all(os.getenv('RIDE24_TEST_'+r+'_TOKEN') for r in ('CLIENT','PARTNER')):
        report('Required privacy coverage','FAIL','Privacy cutover needs client and partner test tokens')
    if args.phase=='after' and not args.baseline:
        report('Baseline comparison','WARN','No prior report provided; standalone checks only')
    if args.baseline:
        try:
            prior=json.loads(args.baseline.read_text(encoding='utf-8'))
            old={x['name']:x['status'] for x in prior['tests']}
            current={x['name']:x['status'] for x in RESULTS}
            for name,status in old.items():
                if status=='PASS' and current.get(name)!='PASS':
                    report('Regression: '+name,'FAIL','Previously PASS, now '+str(current.get(name,'missing')))
            for name,old_count in prior.get('counts',{}).items():
                if name in COUNTS and COUNTS[name]!=old_count:
                    report('Count drift: '+name,'WARN',f'{old_count} -> {COUNTS[name]} (verify expected business changes)')
        except (OSError,ValueError,KeyError,TypeError) as exc:
            report('Baseline comparison','FAIL',type(exc).__name__)
    totals={s:sum(x['status']==s for x in RESULTS) for s in ('PASS','FAIL','WARN','SKIP')}
    result={'version':1,'phase':args.phase,'time_utc':dt.datetime.now(dt.timezone.utc).isoformat(),'summary':totals,'counts':COUNTS,'tests':RESULTS}
    args.report.parent.mkdir(parents=True,exist_ok=True)
    args.report.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print('SUMMARY',json.dumps(totals),flush=True)
    return 1 if totals['FAIL'] else 0

if __name__=='__main__':
    sys.exit(main())
