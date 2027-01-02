import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('ride24_smoke',Path(__file__).with_name('run.py'))
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

class SmokeTests(unittest.TestCase):
    def setUp(self):
        m.RESULTS.clear(); m.COUNTS.clear()
    def test_denial_requires_permission_code(self):
        with patch.object(m,'api',return_value=(401,{}, {'code':'42501'})):
            m.deny('denied','partners',{},'fake')
        self.assertEqual(m.RESULTS[-1]['status'],'PASS')
        with patch.object(m,'api',return_value=(401,{}, {'code':'invalid_token'})):
            m.deny('not permission denial','partners',{},'fake')
        self.assertEqual(m.RESULTS[-1]['status'],'FAIL')
    def test_pending_privacy_visible(self):
        with patch.object(m,'api',return_value=(200,{},[])):
            m.deny('pending','partners',{},'fake',pending=True)
            m.deny('strict','partners',{},'fake')
        self.assertEqual([x['status'] for x in m.RESULTS],['WARN','FAIL'])
    def test_count_requires_real_value_and_rows(self):
        with patch.object(m,'api',return_value=(206,{'Content-Range':'0-0/42'},[{'id':'not-logged'}])):
            m.allow('active','partners',{},'fake',minimum=1,count_key='partners')
        self.assertEqual(m.COUNTS['partners'],42)
        self.assertNotIn('not-logged',str(m.RESULTS))
        with patch.object(m,'api',return_value=(200,{},[])):
            m.allow('empty','partners',{},'fake',minimum=1)
        self.assertEqual(m.RESULTS[-1]['status'],'FAIL')
    def test_key_guard(self):
        with patch.dict(m.os.environ,{'RIDE24_PUBLIC_KEY':'sb_secret_invalid'}):
            with self.assertRaises(ValueError): m.public_key()
    def test_wrong_host_never_gets_key(self):
        with self.assertRaises(ValueError): m.get('https://example.com',key='test')

if __name__=='__main__': unittest.main()
