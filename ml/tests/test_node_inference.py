import json, subprocess, unittest
from pathlib import Path
import numpy as np
from model.train import load_rows, trusted_load
from model.features import History, features, matrix
from readiness.core import instant, split_ranges
from readiness.synthetic import DEFAULTS

def node(value):
    result=subprocess.run(['node','../backend/scripts/forest-parity.mjs'],input=json.dumps(value),text=True,capture_output=True,check=True)
    return json.loads(result.stdout)

class NodeInferenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root=Path('models/rf-v1')
        cls.model=trusted_load(root/'forest.joblib',json.loads((root/'manifest.json').read_text()))

    def test_all_validation_and_test_predictions_equal_python(self):
        history=History(load_rows()); ranges=split_ranges(instant(DEFAULTS['start']))
        for split in ['validation','test']:
            x,*_=matrix(history,ranges[split],True)
            wire=[[None if np.isnan(v) else v for v in r] for r in x]
            np.testing.assert_allclose(node(dict(rows=wire)),self.model.predict(x),rtol=0,atol=1e-8)

    def test_float32_threshold_boundaries_and_imputation(self):
        rows=[np.full(28,np.nan),np.zeros(28)]
        for tree in self.model['forest'].estimators_:
            t=tree.tree_
            for n in range(min(20,t.node_count)):
                if t.feature[n]<0:continue
                for v in [np.float32(t.threshold[n]),np.nextafter(np.float32(t.threshold[n]),np.float32(np.inf)),np.nextafter(np.float32(t.threshold[n]),np.float32(-np.inf))]:
                    r=self.model['imputer'].statistics_.copy();r[t.feature[n]]=float(v);rows.append(r)
        x=np.array(rows)
        np.testing.assert_allclose(node(dict(rows=[[None if np.isnan(v) else v for v in r] for r in x])),self.model.predict(x),rtol=0,atol=1e-8)

    def test_simulator_features_and_24_inference_match_python(self):
        for origin in ['2026-12-05T17:00:00Z','2026-12-06T04:00:00Z','2027-01-01T00:00:00Z']:
            result=node(dict(operation='scenario',origin=origin))
            rows=[dict(end=r['end'],available_at=r['availableAt'],quality=r['quality'],load_kw=r['powerKw']) for r in result['rows']]
            x=np.array([features(History(rows),instant(origin),h) for h in range(1,25)])
            js=np.array([[np.nan if v is None else v for v in r] for r in result['features']])
            np.testing.assert_allclose(js,x,rtol=0,atol=1e-10,equal_nan=True)
            np.testing.assert_allclose(node(dict(rows=result['features'])),self.model.predict(x),rtol=0,atol=1e-8)
