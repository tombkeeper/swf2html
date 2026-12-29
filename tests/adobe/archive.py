"""Create a new oracle candidate, never replace the reviewed reference automatically."""
import json
import zipfile
from pathlib import Path
from prepare import WORK, CASES, digest, source


if __name__=="__main__":
    out=WORK/"adobe32-candidate.zip"
    with zipfile.ZipFile(out,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=2) as z:
        for case in CASES:
            folder=WORK/"live"/case["id"]
            log=json.loads((folder/"capture.json").read_bytes())
            if log["swfHash"]!=digest(source(case)):
                raise ValueError("Wrong SWF")
            shots={row["label"]:row for row in log["shots"]}
            names=["capture.json","meter.json"]
            if "replay" not in shots:
                names.append("replay-observation.json")
            for label,row in shots.items():
                if not label.isalnum() or digest((folder/(label+".jpg")).read_bytes())!=row["hash"]:
                    raise ValueError("Invalid capture")
                names.append(label+".jpg")
            for name in names:
                z.write(folder/name,case["id"]+"/"+name)
    print(out,digest(out.read_bytes()))
