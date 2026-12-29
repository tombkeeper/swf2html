"""Negative controls for the measurement pipeline, independent of production code."""
import unittest
import numpy as np
from PIL import Image
from compare import align_audio, distance, failures, windows
from prepare import CASES


class Checks(unittest.TestCase):
    def test_visual_change(self):
        a=Image.new("RGB",(90,80),"red")
        b=Image.new("RGB",a.size,"yellow")
        self.assertEqual(distance(a,a),(0,0))
        self.assertEqual(distance(a,b),(85,100))

    def test_audio(self):
        t=np.arange(0,10501,10)
        v=np.random.default_rng(17).random(211)[t//50]
        def samples(values):
            return np.column_stack((t,values))
        same=align_audio(samples(v),samples(np.roll(v,15)),10000)
        self.assertEqual(same["globalFit"][4],150)
        self.assertAlmostEqual(same["medianR"],1)
        with self.assertRaises(ValueError):
            align_audio(samples(v),samples(v*0),10000)
        with self.assertRaises(ValueError):
            align_audio(samples(v)[:400],samples(v),10000)

    def test_regressions(self):
        r=dict(case=dict(first=1,last=101,fps=10,gaps=[[2,6],[10,15]]),
               stats=dict(mae=[1]*3,over=[1]*3,shift=[20]*3,firstLast=10,htmlCount=101,fps=10,htmlFps=10),
               loading=dict(start=1,shots=[dict(mae=2,over=3)],menuSeconds=9.61,expected=9.6),
               meta=dict(initial=1),
               audio=dict(phase=[10,20,35],spread=.1,restart=0,medianR=.9,globalFit=[0,5,.8,.9,0],blocks=[[0,5,.8,.9,0]],
                          streams=[1,7,16],gaps=[[2,6,.4,.4]]),
               ui=dict(cancel=(1,1),last=(1,1)))
        r["audio"]["repeat"]={"html":r["audio"].copy()}
        self.assertFalse(failures(r))
        r["audio"]["repeat"]["html"]["medianR"]=.2
        self.assertEqual(failures(r),["repeat"])
        r["audio"]["repeat"]["html"]["medianR"]=.9
        r["loading"]["menuSeconds"]=0
        r["audio"]["phase"][1]=110
        self.assertEqual(set(failures(r)),{"opening","sync"})
        r["loading"]["menuSeconds"]=9.6
        r["audio"]["phase"][1]=20
        r["stats"]["fps"]=4
        r["stats"]["mae"]=[8]*3
        r["stats"]["firstLast"]=None
        r["ui"]["cancel"]=(40,35)
        r["audio"]["gaps"]=[[2,6,.4,0]]
        r["audio"]["streams"]=[1,9]
        r["audio"]["medianR"]=0
        self.assertEqual(set(failures(r)),{"speed","visual","progress","interaction","events","scheduling","audio"})

    def test_stream_replacement(self):
        def start(n,t):
            return {"frame":n,"args":[t,0,3],"duration":20}
        events=[start(99,0),start(99,.01),start(268,17),start(341,24)]
        with self.assertRaisesRegex(ValueError,"Overlapping"):
            windows(CASES[1],events)
        events[0]["stop"]=.01
        self.assertEqual(windows(CASES[1],events),([99,268,341],1))
        events[1]["args"][0]=.25
        with self.assertRaisesRegex(ValueError,"Unexpected"):
            windows(CASES[1],events)


if __name__=="__main__":
    unittest.main()
