import hashlib
from pathlib import Path
import tempfile
import unittest

from bella_jobs import PROMPT_VERSION, claim_model, complete_model
from broker import claim, connect, enqueue, finish
from manage import admissions

class BellaGrantsTest(unittest.TestCase):
    def test_public_workspace_approval_single_use_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            db=admissions(connect(Path(tmp)/'jobs'))
            sha=hashlib.sha256(b'hello').hexdigest()
            permit={'workspace':'default','domain':'98wiki','sha':sha,'asset':'example'}
            enqueue(db,'98wiki',sha,'txt',5)
            original=claim(db,100)
            finish(db,original['lease'],{'sha':sha,'version':original['version'],'worker':'sample',
              'text':'hello','points':[{'unit':'paragraph','index':1,'text':'hello'}],'signalTier':'low'})
            db.execute("INSERT INTO decisions VALUES('98wiki',?,'default','internal')",(sha,))
            self.assertIsNone(claim_model(db,[permit],lambda _:True))
            db.execute("UPDATE decisions SET confidentiality='public'")
            self.assertIsNone(claim_model(db,[],lambda _:True))
            with self.assertRaises(ValueError):
                claim_model(db,[permit]*4,lambda _:True)
            self.assertIsNone(claim_model(db,[dict(permit,workspace='99wiki')],lambda _:True))
            self.assertIsNone(claim_model(db,[permit],lambda _:False))
            task=claim_model(db,[permit],lambda _:True)
            self.assertEqual(task['points'],['hello'])
            self.assertIsNone(claim_model(db,[permit],lambda _:True))
            answer={'gateway':'Bella','promptVersion':PROMPT_VERSION,'summary':'sample','citations':[1],'model':'GLM-5.3-Flash'}
            with self.assertRaises(ValueError):
                complete_model(db,task['lease'],dict(answer,model='wrong'))
            with self.assertRaises(ValueError):
                complete_model(db,task['lease'],dict(answer,citations=[7]))
            self.assertEqual(complete_model(db,task['lease'],answer),'accepted')
            self.assertEqual(complete_model(db,task['lease'],answer),'accepted')
            with self.assertRaises(ValueError):
                complete_model(db,task['lease'],dict(answer,summary='changed'))
            db.close()

    def test_cli_requires_verified_wrapper_and_real_model_usage(self):
        from bella import check_gateway, load_config, summarize
        from unittest.mock import patch
        import json
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            wrapper = home/'wrapper'
            settings = home/'.claude/settings.json'
            settings.parent.mkdir()
            config = home/'candidate.json'
            def configure(actual):
                envelope = json.dumps({'result': json.dumps({'summary': 'fixture', 'citations': [1]}),
                                       'modelUsage': {actual: {'inputTokens': 1}}})
                wrapper.write_text('#!/bin/sh\ncat >/dev/null\n' + "cat <<'JSON'\n" + envelope + '\nJSON\n')
                wrapper.chmod(0o700)
                config.write_text(json.dumps({'wrapper': str(wrapper), 'model': 'glm-5.3-flash',
                                              'wrapperSha256': hashlib.sha256(wrapper.read_bytes()).hexdigest()}))
                return load_config(config)
            with patch('bella.Path.home', return_value=home):
                settings.write_text(json.dumps({'env': {'ANTHROPIC_BASE_URL': 'https://bella-openapi.ke.com.invalid'}}))
                with self.assertRaises(RuntimeError):
                    check_gateway()
                settings.write_text(json.dumps({'env': {'ANTHROPIC_BASE_URL': 'https://bella-openapi.ke.com'}}))
                self.assertEqual(summarize(['fixture'], configure('GLM-5.3-Flash'))['citations'], [1])
                with self.assertRaises(RuntimeError):
                    summarize(['fixture'], configure('another-model'))
            wrapper.write_text('#!/bin/sh\nexit 1\n')
            with self.assertRaises(RuntimeError):
                load_config(config)
