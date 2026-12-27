import gzip
import io
import runpy
from pathlib import Path
from zipfile import ZipFile

scanner = runpy.run_path(str(Path(__file__).with_name("check-privacy.py")))
patterns = scanner["rules"]()


def detect(data):
    return scanner["inspect"](data, patterns)


assert not detect(b"git@host:group/codex-task-desk.git")
assert not detect(b"git@example.invalid:" + b"project/other.git")
assert detect(b"git@example.invalid:" + b"team/codex-task-desk.git")
assert detect(b"ou_" + b"f" * 32)
assert detect(b"https:" + b"//example.invalid/user/codex-task-desk.git")
assert detect(b"state/" + b"desk.sqlite")
assert detect(b"sk-" + b"0" * 28)
archive = io.BytesIO()
with ZipFile(archive, "w") as package:
    package.writestr("update.gz", gzip.compress(b"/Users" + b"/example/.config"))
assert detect(archive.getvalue())
for digest in scanner["PUBLISHED"]:
    name = b"updates/" + digest + b".json.gz"
    data = Path(name.decode()).read_bytes()
    assert scanner["unchanged_release"]("HEAD", name, data)
    assert not scanner["unchanged_release"](None, name, data)
    assert not scanner["unchanged_release"]("HEAD", name, data + b"changed")
    assert not scanner["unchanged_release"]("HEAD", b"renamed.gz", data)
    assert detect(data) == {"仓库地址"}
print("脱敏规则测试通过")
