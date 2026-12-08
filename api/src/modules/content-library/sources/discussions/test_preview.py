import json
import tempfile
import unittest
from pathlib import Path
from preview import preview

class PreviewTest(unittest.TestCase):
    def test_physical_groups_inferred_categories_and_private_exclusions(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            docs = root / "docs/discussions"
            (docs / ".state").mkdir(parents=True)
            groups = [
                {"id":"oc_a","domain":"beike","groupIds":["oc_a"]},
                {"id":"oc_b","domain":"beike","groupIds":["oc_b","oc_c"]},
                {"id":"bank","domain":"jiangsu","groupIds":["oc_d","oc_e"]},
                {"id":"dm","domain":"office","groupIds":["private"],"isDM":True},
            ]
            (root / "group-mappings.json").write_text(json.dumps({"mappings":groups,
                "filter":{"global":{"dropLowSignal":False},"byDomain":{"jiangsu":{"dropLowSignal":True}}}}))
            pairs = [('oc_a','oc_a'),('oc_b','oc_b'),('bank','bank'),('oc_d','oc_d'),
                     ('oc_a','oc_d'),('dm','dm'),('unknown','unknown'),('oc_a','oc_e')]
            for n,(header,state) in enumerate(pairs):
                node = f'DISCUSS-{n:03}'
                (docs / (node+'.md')).write_text(f'---\nid: {node}\ngroupTag: {{id: {header}}}\n---\nprivate example oc_d')
                (docs/'.state'/(node+'.state.json')).write_text(json.dumps({'groupTag':{'id':state},'signalTier':'low'}))
            (docs/'.state'/'DISCUSS-999.state.json').write_text('{}')
            result = preview(root)
            self.assertEqual(result['matchedCounts'], {'default':1,'99wiki':1})
            self.assertEqual(result['counts']['excluded_private'], 1)
            self.assertEqual(result['counts']['ambiguous_group'], 2)
            self.assertEqual(result['counts']['conflicting_tags'], 2)
            self.assertEqual(result['orphanStateCount'], 1)
            self.assertEqual([n['dropRecordedLowSignal'] for n in result['matched']], [False,True])
            self.assertNotIn('private example', json.dumps(result))
            self.assertNotIn('DISCUSS-005', json.dumps(result))
            self.assertEqual(preview(root), result)
