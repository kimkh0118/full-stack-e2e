"""Fill one regular applicant's scores in the backend's XLSX template."""
import io
import re
import sys
import xml.etree.ElementTree as ET
from zipfile import ZipFile, ZIP_DEFLATED

number, interview, ncs = (int(value) for value in sys.argv[1:])
sheet = "xl/worksheets/sheet1.xml"
namespace = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
output = io.BytesIO()

with ZipFile(io.BytesIO(sys.stdin.buffer.read())) as source:
    xml = source.read(sheet).decode("utf-8")
    rows = []
    for row in ET.fromstring(xml).iter(namespace + "row"):
        cell = row.find(f"{namespace}c[@r='A{row.attrib['r']}']/{namespace}v")
        # 수험번호가 1001.0처럼 실수로 저장돼 있어서 숫자로 비교한다.
        if cell is not None and float(cell.text) == number:
            rows.append(row.attrib["r"])
    if len(rows) != 1:
        raise ValueError("Expected one row for the applicant in the score template.")

    for column, score in (("D", interview), ("E", ncs)):
        address = column + rows[0]
        cell = rf'(<c\b(?=[^>]*\br="{address}")[^>]*?)(?:\s*/>|>.*?</c>)'
        def replace(match):
            opening = re.sub(r'\s+t="[^"]*"', '', match[1])
            return f'{opening} t="n"><v>{score}</v></c>'
        xml, count = re.subn(cell, replace, xml, flags=re.DOTALL)
        if count != 1:
            raise ValueError(f"Missing score cell {address}.")

    # G열(응시 여부)은 수식이라 값이 비어 있다. 백엔드는 엑셀이 저장해 둔 계산 결과를 읽으므로
    # 엑셀에서 저장한 것처럼 결과(TRUE)를 같이 넣는다. 안 넣으면 불참(NO_SHOW)으로 처리된다.
    show = rf'(<c\b(?=[^>]*\br="G{rows[0]}")[^>]*?)>(<f>.*?</f>)(?:<v>.*?</v>)?</c>'
    def cache(match):
        opening = re.sub(r'\s+t="[^"]*"', '', match[1])
        return f'{opening} t="b">{match[2]}<v>1</v></c>'
    xml, count = re.subn(show, cache, xml, flags=re.DOTALL)
    if count != 1:
        raise ValueError(f"Missing formula cell G{rows[0]}.")

    with ZipFile(output, "w", ZIP_DEFLATED) as target:
        for name in source.namelist():
            target.writestr(name, xml.encode("utf-8") if name == sheet else source.read(name))

sys.stdout.buffer.write(output.getvalue())
