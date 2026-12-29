"""Compute repeat coverage from text records with source locations."""
import argparse
import json
import unicodedata
import xml.etree.ElementTree as ET
from bisect import bisect_right
from pathlib import Path
from zipfile import ZipFile


def normalized(text):
    return ''.join(char for char in unicodedata.normalize('NFKC', text).casefold() if char.isalnum())


class MatchIndex:
    """Suffix automaton retaining one position for each indexed substring."""

    def __init__(self, text):
        self.edges, self.length, self.link, self.end = [{}], [0], [-1], [-1]
        last = 0
        for position, char in enumerate(text):
            current = self.add({}, self.length[last] + 1, 0, position)
            parent = last
            while parent >= 0 and char not in self.edges[parent]:
                self.edges[parent][char] = current
                parent = self.link[parent]
            if parent >= 0:
                found = self.edges[parent][char]
                if self.length[parent] + 1 != self.length[found]:
                    clone = self.add(self.edges[found].copy(), self.length[parent] + 1,
                                     self.link[found], self.end[found])
                    while parent >= 0 and self.edges[parent].get(char) == found:
                        self.edges[parent][char] = clone
                        parent = self.link[parent]
                    self.link[found] = clone
                    found = clone
                self.link[current] = found
            last = current

    def add(self, edges, length, link, end):
        self.edges.append(edges)
        self.length.append(length)
        self.link.append(link)
        self.end.append(end)
        return len(self.edges) - 1

    def evidence(self, text, minimum):
        state = length = 0
        intervals = []
        for position, char in enumerate(text):
            while state and char not in self.edges[state]:
                state = self.link[state]
                length = self.length[state]
            next_state = self.edges[state].get(char)
            if next_state is None:
                state = length = 0
                continue
            state = next_state
            length += 1
            if length >= minimum:
                start = position + 1 - length
                match = (start, position + 1, self.end[state] + 1 - length)
                if intervals and intervals[-1][0] == start:
                    intervals[-1] = match
                else:
                    intervals.append(match)
        return intervals


def extract(path):
    extension = path.suffix.lower()
    if extension == '.txt':
        return [(f'第 {index} 行', line) for index, line in enumerate(path.read_text(encoding='utf-8-sig').splitlines(), 1)], []
    if extension == '.pdf':
        from pypdf import PdfReader
        pdf = PdfReader(path)
        records, unread = [], []
        for index, page in enumerate(pdf.pages, 1):
            locator = f'第 {index} 页'
            try:
                text = page.extract_text() or ''
            except (ValueError, TypeError, RuntimeError):
                text = ''
            if not normalized(text):
                unread.append(locator + '无可读文字')
            records.append((locator, text))
        return records, unread
    if extension == '.docx':
        word = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
        with ZipFile(path) as archive:
            parts = [name for name in archive.namelist() if name == 'word/document.xml' or
                     (name.startswith(('word/header', 'word/footer', 'word/footnotes', 'word/endnotes')) and name.endswith('.xml'))]
            if 'word/document.xml' not in parts:
                raise ValueError('DOCX 缺少正文')
            return [(f'{part} · 段 {index}', ''.join(node.text or '' for node in paragraph.iter(word + 't')))
                    for part in parts for index, paragraph in enumerate(ET.fromstring(archive.read(part)).iter(word + 'p'), 1)], []
    if extension == '.xlsx':
        from openpyxl import load_workbook
        workbook = load_workbook(path, read_only=True, data_only=True)
        try:
            return [(f'{sheet.title} · 第 {index} 行', ' '.join(str(cell) for cell in cells if cell is not None))
                    for sheet in workbook.worksheets for index, cells in enumerate(sheet.values, 1)], []
        finally:
            workbook.close()
    if extension == '.xls':
        from xlrd import open_workbook
        workbook = open_workbook(path)
        return [(f'{sheet.name} · 第 {index + 1} 行', ' '.join(map(str, sheet.row_values(index))))
                for sheet in workbook.sheets() for index in range(sheet.nrows)], []
    raise ValueError(f'无法读取此格式：{extension}')


def load(path, name=None):
    if path.suffix.lower() == '.json':
        data = json.loads(path.read_text(encoding='utf-8-sig'))
        records = [(str(record['locator']), record['text']) for record in data['records']]
        unread = data.get('unread', [])
        name = name or str(data['name'])
    else:
        try:
            records, unread = extract(path)
        except Exception as error:
            records, unread = [], [f'未抽取：{error}']
    return {'name': name or path.name, 'unread': unread,
            'records': [(locator, normalized(text)) for locator, text in records]}


def section(key, title, blocks, empty):
    return {'id': key, 'title': title, 'emptyMessage': empty,
            'groups': [{'id': 'results', 'title': title, 'blocks': blocks}] if blocks else []}


def table(columns, rows):
    return {'type': 'table', 'columns': columns,
            'rows': [{'cells': cells, 'source': source} for cells, source in rows]}


def report(base, targets, excludes, minimum):
    records = [(locator, text) for locator, text in base['records'] if text]
    if sum(len(text) for _, text in records) + sum(len(text) for doc in excludes for _, text in doc['records']) > 1_000_000:
        raise ValueError('基准和排除材料合计超过 100 万个可索引字符，请按包段分批查重。')
    offsets, offset = [], 0
    for _, text in records:
        offsets.append(offset)
        offset += len(text) + 1
    reference = MatchIndex('\0'.join(text for _, text in records))
    exclusion = MatchIndex('\0'.join(text for doc in excludes for _, text in doc['records']))
    summaries, detail = [], []
    for target in targets:
        total = excluded = matched = match_count = 0
        examples = []
        for locator, text in target['records']:
            total += len(text)
            # Split out excluded intervals so a repeat cannot bridge an excluded passage.
            cursor = 0
            spans = []
            for start, end, _ in exclusion.evidence(text, minimum):
                if start > cursor:
                    spans.append((cursor, start))
                excluded += max(0, end - max(start, cursor))
                cursor = max(cursor, end)
            spans.append((cursor, len(text)))
            for offset, end in spans:
                covered = 0
                for left, right, ref in reference.evidence(text[offset:end], minimum):
                    if right <= covered:
                        continue
                    matched += right - max(left, covered)
                    covered = right
                    match_count += 1
                    if len(examples) < 200:
                        original = records[bisect_right(offsets, ref) - 1][0]
                        excerpt = text[offset + left:offset + min(right, left + 180)]
                        if right - left > 180:
                            excerpt += '…'
                        examples.append(([target['name'], excerpt, str(right - left)],
                                         f"基准：{base['name']} · {original}\n待查：{target['name']} · {locator}"))
        effective = total - excluded
        if not records or not total:
            rate = '无法计算'
        elif not effective:
            rate = '全部排除'
        else:
            rate = f'{100 * matched / effective:.2f}%'
        summaries.append(([target['name'], rate, str(matched), str(effective), str(excluded)],
                          f"基准：{base['name']}\n待查：{target['name']}"))
        if examples:
            block = table(['待查文件', '重复片段（规范化文本）', '片段字符数'], examples)
            block['title'] = f"{target['name']} · 展示 {len(examples)} / {match_count} 条定位"
            detail.append(block)
    coverage = [base, *targets, *excludes]
    sources = [([doc['name'], str(sum(len(text) for _, text in doc['records'])),
                 '；'.join(map(str, doc.get('unread', []))) or ('有可读正文' if any(text for _, text in doc['records']) else '无可读正文')],
                doc['name']) for doc in coverage]
    return {
        'title': '标书查重报告',
        'summary': f'已检查 {len(targets)} 份待查文档。最短连续重复 {minimum} 字符，重复率按合并后的重复字符数除以排除公共文本后的有效字符数计算。',
        'sections': [
            section('overview', '查重概况', [table(['待查文件', '重复率', '重复字符', '有效字符', '排除字符'], summaries)], ''),
            section('matches', '重复片段', detail, '没有找到达到阈值的可定位重复片段'),
            section('coverage', '文件与覆盖范围', [table(['文件', '可读字符', '抽取情况'], sources)], ''),
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', type=Path, required=True)
    parser.add_argument('--targets', type=Path, required=True, nargs='+')
    parser.add_argument('--exclude', type=Path, nargs='+', default=[])
    parser.add_argument('--names', nargs='+', help='依次使用基准、各待查、各排除文件的原始显示名称')
    parser.add_argument('--minimum', type=int, default=20, choices=range(8, 201), metavar='8–200')
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    paths = [args.base, *args.targets, *args.exclude]
    if args.names and len(args.names) != len(paths):
        parser.error('--names 与各文件总数不一致')
    loaded = [load(path, name) for path, name in zip(paths, args.names or [None] * len(paths))]
    boundary = 1 + len(args.targets)
    result = report(loaded[0], loaded[1:boundary], loaded[boundary:], args.minimum)
    args.out.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
