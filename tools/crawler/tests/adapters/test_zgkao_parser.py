"""parser.py 的 TDD 测试。

索引页：从表格提取试卷条目（学科/区县/年级/考试类型/年份/详情 URL）。
详情页：从 __NUXT_DATA__ 提取 PDF 下载链接。
"""

import pytest
from bs4 import BeautifulSoup

from parser import IndexParser, DetailParser, PaperItem, PdfLink


INDEX_HTML = """
<html><body>
<table>
  <tr><td colspan="4"><strong>2026海淀初三二模试卷&答案</strong></td></tr>
  <tr><td>科目</td><td>2026年</td><td>2025年</td><td>2024年</td></tr>
  <tr>
    <td>语文</td>
    <td><a href="https://www.zgkao.com/shitiku/90298.html" target="_blank">试卷 | 答案</a></td>
    <td><a href="https://www.zgkao.com/shitiku/82020.html">试卷 | 答案</a></td>
    <td>收集中</td>
  </tr>
  <tr>
    <td>数学</td>
    <td><a href="https://www.zgkao.com/shitiku/90299.html">试卷</a></td>
    <td>收集中</td>
    <td>收集中</td>
  </tr>
</table>
<table>
  <tr><td colspan="4"><strong>2026西城初三二模试卷&答案</strong></td></tr>
  <tr><td>科目</td><td>2026年</td><td>2025年</td><td>2024年</td></tr>
  <tr>
    <td>语文</td>
    <td><a href="https://www.zgkao.com/shitiku/90303.html">试卷 | 答案</a></td>
    <td>收集中</td>
    <td>收集中</td>
  </tr>
</table>
</body></html>
"""

DETAIL_HTML = """
<html><body>
<h1>2026年北京西城初三二模数学试卷在哪能下载?</h1>
<div><span>下载</span></div>
<script id="__NUXT_DATA__" type="application/json">
[["Reactive",1],{"data":2},"2026北京西城初三二模数学 有答案.pdf","https://cdn.zgkao.com/zixunzhan/17797587243432026北京西城初三二模数学 有答案.pdf"]
</script>
</body></html>
"""

DETAIL_HTML_NO_PDF = """
<html><body>
<h1>2026年北京西城初三二模数学试卷在哪能下载?</h1>
<script id="__NUXT_DATA__" type="application/json">
[["Reactive",1],{"data":2},"no pdf here"]
</script>
</body></html>
"""

# 双 PDF 链接：一份文件名显式写「无答案」，另一份是「答案」
DETAIL_HTML_SPLIT_WITH_NO_ANSWER = """
<html><body>
<script id="__NUXT_DATA__" type="application/json">
["Reactive",
 "2024北京四中初三（上）期中数学   无答案.pdf",
 "https://cdn.zgkao.com/zixunzhan/202411/76387.pdf",
 "2024北京四中初三（上）期中数学答案.pdf",
 "https://cdn.zgkao.com/zixunzhan/202411/76387-answer.pdf"]
</script>
</body></html>
"""

# 2024 页面结构：__NUXT_DATA__ 不含 PDF URL，PDF 在 <a class="download" href="..."> 中
DETAIL_HTML_2024 = """
<html><body>
<h1>2024年海淀初三二模数学试卷和答案可以下载了!</h1>
<script id="__NUXT_DATA__" type="application/json">
[["Reactive",1],{"data":2},"some image","https://cdn.zgkao.com/zixunzhan/img.png"]
</script>
<p><a class="download" href="https://cdn.zgkao.com/17169649993212024北京海淀初三二模数学（教师版）.pdf"><strong>立即下载：</strong>2024年海淀初三二模数学试卷及答案</a></p>
</body></html>
"""


class TestIndexParser:
    def test_extracts_all_paper_items(self):
        items = IndexParser.parse(INDEX_HTML)
        assert len(items) == 4

    def test_extracts_district_from_header(self):
        items = IndexParser.parse(INDEX_HTML)
        districts = {item.district for item in items}
        assert "海淀" in districts
        assert "西城" in districts

    def test_extracts_subject_from_row(self):
        items = IndexParser.parse(INDEX_HTML)
        subjects = {item.subject for item in items}
        assert "语文" in subjects
        assert "数学" in subjects

    def test_extracts_year_from_column_header(self):
        items = IndexParser.parse(INDEX_HTML)
        years = {item.year for item in items}
        assert "2026" in years
        assert "2025" in years

    def test_extracts_grade_from_header(self):
        items = IndexParser.parse(INDEX_HTML)
        assert all(item.grade == "初三" for item in items)

    def test_extracts_exam_type_from_header(self):
        items = IndexParser.parse(INDEX_HTML)
        assert all(item.exam_type == "二模" for item in items)

    def test_extracts_detail_url(self):
        items = IndexParser.parse(INDEX_HTML)
        urls = {item.detail_url for item in items}
        assert "https://www.zgkao.com/shitiku/90298.html" in urls
        assert "https://www.zgkao.com/shitiku/90299.html" in urls
        assert "https://www.zgkao.com/shitiku/90303.html" in urls

    def test_skips_collecting_cells(self):
        items = IndexParser.parse(INDEX_HTML)
        assert all(item.detail_url for item in items)
        assert len(items) == 4

    def test_returns_empty_for_no_tables(self):
        items = IndexParser.parse("<html><body>no table</body></html>")
        assert items == []

    def test_parses_secondary_index_table_with_district_column(self):
        html = """
        <html><body>
        <table>
          <tr><td colspan="5"><strong>2023海淀初三二模试卷&答案汇总</strong></td></tr>
          <tr><td>区</td><td>科目</td><td>2023年</td><td>2022年</td><td>2021年</td></tr>
          <tr>
            <td>海淀区</td>
            <td>语文</td>
            <td><a href="https://www.zgkao.com/zk/202305/61530.html">试卷</a></td>
            <td><a href="https://www.zgkao.com/zk/202301/57975.html">试卷丨答案</a></td>
            <td><a href="https://www.zgkao.com/zk/202103/44690.html">试卷|答案</a></td>
          </tr>
          <tr>
            <td>海淀区</td>
            <td>数学</td>
            <td><a href="https://www.zgkao.com/zk/202305/61551.html">试卷</a></td>
            <td>收集中</td>
            <td>收集中</td>
          </tr>
        </table>
        </body></html>
        """
        items = IndexParser.parse(html)
        assert len(items) == 4
        subjects = [i.subject for i in items]
        assert subjects == ["语文", "语文", "语文", "数学"]
        years = [i.year for i in items]
        assert "2023" in years
        assert "2022" in years
        assert "2021" in years
        assert all(i.district == "海淀" for i in items)
        assert all(i.grade == "初三" for i in items)
        assert all(i.exam_type == "二模" for i in items)
        urls = [i.detail_url for i in items]
        assert "https://www.zgkao.com/zk/202305/61530.html" in urls
        assert "https://www.zgkao.com/zk/202305/61551.html" in urls

    def test_parses_secondary_index_table_with_rowspan_district(self):
        html = """
        <html><body>
        <table>
          <tr><td colspan="3"><strong>2023海淀初三二模试卷&答案汇总</strong></td></tr>
          <tr><td>区</td><td>科目</td><td>2023年</td></tr>
          <tr>
            <td rowspan="2">海淀区</td>
            <td>语文</td>
            <td><a href="https://www.zgkao.com/zk/202305/61530.html">试卷</a></td>
          </tr>
          <tr>
            <td>数学</td>
            <td><a href="https://www.zgkao.com/zk/202305/61551.html">试卷</a></td>
          </tr>
        </table>
        </body></html>
        """
        items = IndexParser.parse(html)
        assert len(items) == 2
        subjects = [i.subject for i in items]
        assert subjects == ["语文", "数学"]
        assert all(i.district == "海淀" for i in items)
        assert all(i.year == "2023" for i in items)
        urls = [i.detail_url for i in items]
        assert "https://www.zgkao.com/zk/202305/61530.html" in urls
        assert "https://www.zgkao.com/zk/202305/61551.html" in urls

    def test_reads_region_and_school_columns_with_rowspan(self):
        """汇总表的「区域」「学校」用 rowspan 合并，后续行只写科目 + 年份链接。

        回归 `北京各` 事故：不展开 rowspan 就读不到这两列，整表落在表头的
        `北京各区` 上；展开后每行必须拿到真实的区县（以及可选的学校）。
        """
        html = """
        <html><body>
        <table>
          <tr><td colspan="5"><strong>2024-2025学年北京各区初三（上）期中试卷&答案汇总</strong></td></tr>
          <tr><td>区域</td><td>学校</td><td>科目</td><td>2025</td><td>2024</td></tr>
          <tr>
            <td rowspan="3">海淀区</td>
            <td rowspan="2">——</td>
            <td>语文</td>
            <td><a href="https://www.zgkao.com/shitiku/86409.html">试卷 | 答案</a></td>
            <td>/</td>
          </tr>
          <tr>
            <td>数学</td>
            <td><a href="https://www.zgkao.com/shitiku/86419.html">试卷 | 答案</a></td>
            <td>/</td>
          </tr>
          <tr>
            <td>人大附中</td>
            <td>语文</td>
            <td>收集中</td>
            <td><a href="https://www.zgkao.com/shitiku/76272.html">试卷 | 答案</a></td>
          </tr>
          <tr>
            <td rowspan="1">西城区</td>
            <td rowspan="1">北京四中</td>
            <td>数学</td>
            <td><a href="https://www.zgkao.com/shitiku/76280.html">试卷</a></td>
            <td>/</td>
          </tr>
        </table>
        </body></html>
        """
        items = IndexParser.parse(html)
        assert len(items) == 4

        by_url = {i.detail_url: i for i in items}
        assert by_url["https://www.zgkao.com/shitiku/86409.html"].district == "海淀"
        assert by_url["https://www.zgkao.com/shitiku/86409.html"].school == ""
        assert by_url["https://www.zgkao.com/shitiku/86419.html"].district == "海淀"
        assert by_url["https://www.zgkao.com/shitiku/86419.html"].school == ""
        assert by_url["https://www.zgkao.com/shitiku/76272.html"].district == "海淀"
        assert by_url["https://www.zgkao.com/shitiku/76272.html"].school == "人大附中"
        assert by_url["https://www.zgkao.com/shitiku/76272.html"].year == "2024"
        assert by_url["https://www.zgkao.com/shitiku/76280.html"].district == "西城"
        assert by_url["https://www.zgkao.com/shitiku/76280.html"].school == "北京四中"

    def test_generic_summary_header_does_not_become_district(self):
        """`北京各区` 是“全北京各区汇总”，不是区县 —— 必须归空交给下一级回退。"""
        html = """
        <html><body>
        <table>
          <tr><td colspan="3"><strong>2024-2025学年北京各区初三（上）期中试卷&答案汇总</strong></td></tr>
          <tr><td>科目</td><td>2025</td><td>2024</td></tr>
          <tr><td>数学</td><td><a href="https://www.zgkao.com/shitiku/86419.html">试卷</a></td><td>/</td></tr>
        </table>
        </body></html>
        """
        items = IndexParser.parse(html)
        assert len(items) == 1
        assert items[0].district == ""
        assert items[0].school == ""

    def test_district_prefix_year_is_stripped(self):
        """`2024年大兴区初三一模` 曾解析出 `年大兴`（文件名里就是 `…-年大兴-…`）。"""
        html = """
        <html><body>
        <table>
          <tr><td colspan="2"><strong>2024年大兴区初三一模试卷&答案</strong></td></tr>
          <tr><td>科目</td><td>2024</td></tr>
          <tr><td>数学</td><td><a href="https://www.zgkao.com/shitiku/70323.html">试卷</a></td></tr>
        </table>
        </body></html>
        """
        items = IndexParser.parse(html)
        assert len(items) == 1
        assert items[0].district == "大兴"


# 跨区大汇总表：表格没有跨列标题行，卷种信息只在页面标题里。
# 真实页面 https://www.zgkao.com/shitiku/86887.html（2026 北京初三各区期末汇总）。
SUMMARY_TABLE_HTML = """
<html><head><title>2026年北京初三各区期末试题及答案汇总_北京中考在线</title></head><body>
<table>
  <tr><td>区</td><td>科目</td><td>2026期末考试卷＆答案</td><td>2025期末考试卷＆答案</td></tr>
  <tr>
    <td rowspan="3">海淀区</td>
    <td>语文</td>
    <td><a href="https://www.zgkao.com/shitiku/87009.html">试卷丨答案</a></td>
    <td><a href="https://www.zgkao.com/shitiku/78360.html">试卷 | 答案</a></td>
  </tr>
  <tr>
    <td>数学</td>
    <td><a href="https://www.zgkao.com/shitiku/86970.html">试卷 | 答案</a></td>
    <td>静待更新</td>
  </tr>
  <tr>
    <td>清华附中</td>
    <td><a href="https://www.zgkao.com/shitiku/88029.html">数学试卷</a></td>
    <td>/</td>
  </tr>
  <tr>
    <td>东城区</td>
    <td>北京二中-语文</td>
    <td><a href="https://www.zgkao.com/shitiku/87790.html">试卷丨答案</a></td>
    <td>静待更新</td>
  </tr>
</table>
</body></html>
"""


class TestSummaryTableWithoutTitleRow:
    """跨区汇总表（`86887.html`）：`区 | 科目 | 2026期末考试卷＆答案 …`，无跨列标题行。

    旧实现把前两行都当「找标题」吃掉，整表返回 0 条，整页一份也下不了。
    """

    def test_extracts_items(self):
        items = IndexParser.parse(SUMMARY_TABLE_HTML)
        assert len(items) == 5

    def test_grade_and_exam_type_come_from_page_title(self):
        items = IndexParser.parse(SUMMARY_TABLE_HTML)
        assert items
        assert all(item.grade == "初三" for item in items)
        assert all(item.exam_type == "期末" for item in items)

    def test_year_comes_from_column_header(self):
        items = IndexParser.parse(SUMMARY_TABLE_HTML)
        assert {item.year for item in items} == {"2026", "2025"}

    def test_district_comes_from_row(self):
        items = IndexParser.parse(SUMMARY_TABLE_HTML)
        by_url = {item.detail_url: item for item in items}
        assert by_url["https://www.zgkao.com/shitiku/87009.html"].district == "海淀"
        assert by_url["https://www.zgkao.com/shitiku/87790.html"].district == "东城"

    def test_generic_page_title_district_stays_empty(self):
        """页面标题的「北京初三各区」是范围描述，不是区县 —— 不能写进文件名。"""
        items = IndexParser.parse(SUMMARY_TABLE_HTML)
        assert items
        assert all(item.district != "北京" for item in items)

    def test_school_row_uses_link_text_as_subject(self):
        """「科目」列填学校名时（`清华附中` + 链接「数学试卷」），科目要取链接文字。"""
        items = IndexParser.parse(SUMMARY_TABLE_HTML)
        by_url = {item.detail_url: item for item in items}
        school_row = by_url["https://www.zgkao.com/shitiku/88029.html"]
        assert school_row.subject == "数学"
        assert school_row.school == "清华附中"
        assert school_row.district == "海淀"

    def test_school_row_with_subject_suffix_is_split(self):
        items = IndexParser.parse(SUMMARY_TABLE_HTML)
        by_url = {item.detail_url: item for item in items}
        row = by_url["https://www.zgkao.com/shitiku/87790.html"]
        assert row.subject == "语文"
        assert row.school == "北京二中"
        assert row.district == "东城"

    def test_no_fallback_without_grade_in_page_title(self):
        """页面标题给不出年级时不硬猜，维持旧行为（整表不出条目）。"""
        html = SUMMARY_TABLE_HTML.replace("2026年北京初三各区期末", "北京各区")
        assert IndexParser.parse(html) == []

    def test_title_row_still_wins_over_page_title(self):
        """表内有跨列标题行时，以表内标题为准（页面标题是另一场考试也不受影响）。"""
        html = """
        <html><head><title>2026年北京初三各区期末试题及答案汇总</title></head><body>
        <table>
          <tr><td colspan="2"><strong>2026西城初三二模试卷&答案</strong></td></tr>
          <tr><td>科目</td><td>2026年</td></tr>
          <tr><td>数学</td><td><a href="https://www.zgkao.com/shitiku/90299.html">试卷</a></td></tr>
        </table>
        </body></html>
        """
        items = IndexParser.parse(html)
        assert len(items) == 1
        assert items[0].district == "西城"
        assert items[0].exam_type == "二模"

    def test_district_from_page_title_when_table_has_no_region_column(self):
        """单区汇总表没有「区」列时，区县从页面标题取。"""
        html = """
        <html><head><title>2025-2026学年海淀区初三期末试题及答案汇总</title></head><body>
        <table>
          <tr><td>科目</td><td>2026期末考试卷＆答案</td></tr>
          <tr><td>数学</td><td><a href="https://www.zgkao.com/shitiku/90001.html">试卷</a></td></tr>
        </table>
        </body></html>
        """
        items = IndexParser.parse(html)
        assert len(items) == 1
        assert items[0].district == "海淀"
        assert items[0].grade == "初三"
        assert items[0].exam_type == "期末"


# 中考真题汇总页：真实页面 https://www.zgkao.com/shitiku/89531.html
# 表头是「科目 | 试卷 | 解析」，年份在表标题里，没有区县列；混有作文题目/收集中行。
ZHONGKAO_HTML = """
<html><head><title>2026北京中考真题及答案汇总！附近8年中考试卷_北京中考在线</title></head><body>
<table>
  <tr><td colspan="3"><strong>2026年北京中考真题&答案汇总</strong></td></tr>
  <tr><td>科目</td><td>试卷</td><td>解析</td></tr>
  <tr>
    <td>语文</td>
    <td><a href="https://www.zgkao.com/shitiku/90762.html">试卷 | 答案</a></td>
    <td><a href="https://www.zgkao.com/zhongkao/91211.html">点击查看</a></td>
  </tr>
  <tr>
    <td rowspan="2">英语</td>
    <td><a href="https://www.zgkao.com/shitiku/91246.html">作文题目</a></td>
    <td rowspan="2"><a href="https://www.zgkao.com/shitiku/91258.html">点击查看</a></td>
  </tr>
  <tr>
    <td><a href="https://www.zgkao.com/shitiku/90764.html">试卷 | 答案</a></td>
  </tr>
</table>
<table>
  <tr><td colspan="3"><strong>2025年北京中考真题&答案汇总</strong></td></tr>
  <tr><td>科目</td><td>试卷</td><td>解析</td></tr>
  <tr>
    <td rowspan="2">语文</td>
    <td><a href="https://www.zgkao.com/shitiku/83888.html">试卷 | 答案</a></td>
    <td rowspan="2"><a href="https://www.zgkao.com/zhongkao/83130.html">点击查看</a></td>
  </tr>
  <tr>
    <td><a href="https://www.zgkao.com/shitiku/82983.html">作文题公布</a></td>
  </tr>
  <tr>
    <td>道法</td>
    <td>试卷 | 答案</td>
    <td><a href="https://www.zgkao.com/zhongkao/83186.html">点击查看</a></td>
  </tr>
</table>
</body></html>
"""


class TestZhongkaoSummaryPage:
    """中考真题汇总页（`89531.html`）：`科目 | 试卷 | 解析`，年份在表标题，无年级字样。"""

    def test_extracts_items(self):
        items = IndexParser.parse(ZHONGKAO_HTML)
        assert len(items) == 3

    def test_grade_and_exam_type_are_inferred_from_zhongkao(self):
        items = IndexParser.parse(ZHONGKAO_HTML)
        assert all(item.grade == "初三" for item in items)
        assert all(item.exam_type == "中考" for item in items)

    def test_year_comes_from_table_title(self):
        items = IndexParser.parse(ZHONGKAO_HTML)
        assert {item.year for item in items} == {"2026", "2025"}

    def test_district_stays_empty_for_citywide_exam(self):
        items = IndexParser.parse(ZHONGKAO_HTML)
        assert all(item.district == "" for item in items)

    def test_uses_paper_column_links_and_ignores_analysis_column(self):
        items = IndexParser.parse(ZHONGKAO_HTML)
        urls = [item.detail_url for item in items]
        assert urls == [
            "https://www.zgkao.com/shitiku/90762.html",
            "https://www.zgkao.com/shitiku/90764.html",
            "https://www.zgkao.com/shitiku/83888.html",
        ]
        assert all("/zhongkao/" not in url for url in urls)

    def test_skips_essay_rows_and_rows_without_link(self):
        items = IndexParser.parse(ZHONGKAO_HTML)
        by_url = {item.detail_url: item for item in items}
        assert by_url["https://www.zgkao.com/shitiku/90764.html"].subject == "英语"
        assert by_url["https://www.zgkao.com/shitiku/83888.html"].subject == "语文"
        assert "https://www.zgkao.com/shitiku/91246.html" not in by_url
        assert "https://www.zgkao.com/shitiku/82983.html" not in by_url

    def test_site_suffix_in_page_title_is_not_a_zhongkao_header(self):
        """`_北京中考在线` 是站点名，不能把普通页判成中考页。"""
        assert IndexParser._parse_zhongkao_header("北京各区汇总_北京中考在线") is None
        assert IndexParser._parse_page_header(BeautifulSoup(
            "<html><head><title>北京各区汇总_北京中考在线</title></head></html>", "html.parser"
        )) is None


class TestDetailParser:
    def test_extracts_pdf_url(self):
        links = DetailParser.parse(DETAIL_HTML)
        assert len(links) == 1
        assert links[0].url == "https://cdn.zgkao.com/zixunzhan/17797587243432026北京西城初三二模数学 有答案.pdf"

    def test_extracts_filename(self):
        links = DetailParser.parse(DETAIL_HTML)
        assert links[0].filename == "2026北京西城初三二模数学 有答案.pdf"

    def test_detects_combined_answer_type(self):
        links = DetailParser.parse(DETAIL_HTML)
        assert links[0].has_answer is True

    def test_returns_empty_when_no_pdf(self):
        links = DetailParser.parse(DETAIL_HTML_NO_PDF)
        assert links == []

    def test_returns_empty_when_no_nuxt_data(self):
        links = DetailParser.parse("<html><body>no script</body></html>")
        assert links == []

    def test_handles_multiple_pdf_urls(self):
        html = """
        <html><body>
        <script id="__NUXT_DATA__" type="application/json">
        ["a", "https://cdn.zgkao.com/x/paper.pdf", "b", "https://cdn.zgkao.com/x/answer.pdf"]
        </script>
        </body></html>
        """
        links = DetailParser.parse(html)
        assert len(links) == 2
        urls = {link.url for link in links}
        assert "https://cdn.zgkao.com/x/paper.pdf" in urls
        assert "https://cdn.zgkao.com/x/answer.pdf" in urls

    def test_extracts_pdf_from_download_anchor_when_nuxt_has_no_pdf(self):
        links = DetailParser.parse(DETAIL_HTML_2024)
        assert len(links) == 1
        assert links[0].url == "https://cdn.zgkao.com/17169649993212024北京海淀初三二模数学（教师版）.pdf"

    def test_extracted_download_anchor_filename_from_href(self):
        links = DetailParser.parse(DETAIL_HTML_2024)
        assert links[0].filename == "2024年海淀初三二模数学试卷及答案.pdf"

    def test_download_anchor_marked_as_has_answer_when_filename_says_so(self):
        links = DetailParser.parse(DETAIL_HTML_2024)
        assert links[0].has_answer is True

    def test_uses_anchor_text_as_filename_for_uuid_urls(self):
        html = """
        <html><body>
        <a class="download" href="https://cdn.zgkao.com/zixunzhan/202401/fdd76929-bba0-4b87-86ac-744bb6dd0a3b.pdf">立即下载：2023海淀初三二模语文试卷</a>
        </body></html>
        """
        links = DetailParser.parse(html)
        assert links[0].filename == "2023海淀初三二模语文试卷.pdf"

    def test_marks_answer_when_anchor_text_contains_answer_keyword(self):
        html = """
        <html><body>
        <a class="download" href="https://cdn.zgkao.com/zixunzhan/202401/b7af36d9-665d-4234-a97b-53d7b47a4a96.pdf">立即下载：2023海淀初三二模语文试卷答案</a>
        </body></html>
        """
        links = DetailParser.parse(html)
        assert links[0].has_answer is True
        assert links[0].filename == "2023海淀初三二模语文试卷答案.pdf"

    def test_extracts_multiple_pdf_from_download_anchors(self):
        html = """
        <html><body>
        <a class="download" href="https://cdn.zgkao.com/zixunzhan/202401/aaa.pdf">立即下载：2023海淀初三二模语文试卷</a>
        <a class="download" href="https://cdn.zgkao.com/zixunzhan/202401/bbb.pdf">立即下载：2023海淀初三二模语文试卷答案</a>
        </body></html>
        """
        links = DetailParser.parse(html)
        assert len(links) == 2
        assert links[0].filename == "2023海淀初三二模语文试卷.pdf"
        assert links[1].filename == "2023海淀初三二模语文试卷答案.pdf"
        assert links[0].has_answer is False
        assert links[1].has_answer is True


class TestHasAnswerNegativeMarkers:
    """负向标记优先：文件名说「无答案/无解析」时不得被子串「答案/解析」误判为有答案。"""

    @pytest.mark.parametrize(
        "filename, expected",
        [
            ("2024北京四中初三（上）期中数学   无答案.pdf", False),
            ("2024北京四中初三（上）期中数学无解析.pdf", False),
            ("2024北京四中初三（上）期中数学无参考答案.pdf", False),
            ("2024北京四中初三（上）期中数学不含答案.pdf", False),
            ("2024北京四中初三（上）期中数学有答案.pdf", True),
            ("2024北京四中初三（上）期中数学答案.pdf", True),
            ("2024北京四中初三（上）期中数学（教师版）.pdf", True),
            ("2024北京四中初三（上）期中数学解析.pdf", True),
            ("2024北京四中初三（上）期中数学试卷.pdf", False),
        ],
    )
    def test_marker_classification(self, filename, expected):
        assert DetailParser._has_answer(filename) is expected

    def test_split_pair_marks_no_answer_side_as_paper(self):
        links = DetailParser.parse(DETAIL_HTML_SPLIT_WITH_NO_ANSWER)
        assert len(links) == 2
        by_filename = {link.filename: link.has_answer for link in links}
        assert by_filename["2024北京四中初三（上）期中数学   无答案.pdf"] is False
        assert by_filename["2024北京四中初三（上）期中数学答案.pdf"] is True


class TestPaperItemShape:
    def test_item_has_all_fields(self):
        items = IndexParser.parse(INDEX_HTML)
        item = items[0]
        assert hasattr(item, "subject")
        assert hasattr(item, "district")
        assert hasattr(item, "grade")
        assert hasattr(item, "exam_type")
        assert hasattr(item, "year")
        assert hasattr(item, "detail_url")


class TestParseHeaderDistrict:
    def test_district_before_academic_year_range(self):
        # 海淀区2024-2025学年初三（上）期末考试卷和答案汇总
        header = "海淀区2024-2025学年初三（上）期末考试卷和答案汇总"
        info = IndexParser._parse_header(header)
        assert info["district"] == "海淀"
        assert info["grade"] == "初三"
        assert info["exam_type"] == "（上）期末考"

    def test_district_after_academic_year_range(self):
        header = "2025-2026学年海淀区初二期末试卷&答案汇总"
        info = IndexParser._parse_header(header)
        assert info["district"] == "海淀"
        assert info["grade"] == "初二"
        assert info["exam_type"] == "期末"

    def test_district_after_academic_year_range_with_city_prefix(self):
        """`北京海淀区` 要收成 `海淀`，与 `海淀区…` 表头落到同一个值。

        不统一的话精确匹配的 `--district 海淀` 会漏掉带城市前缀的那批，
        同一目录里也会出现 `海淀` 与 `北京海淀` 两种写法。
        """
        header = "2025-2026学年北京海淀区初一期末试卷&答案汇总"
        info = IndexParser._parse_header(header)
        assert info["district"] == "海淀"

    def test_city_prefix_kept_when_not_a_district(self):
        """`北京四中` 里的「北京」是校名，不能被当作城市前缀去掉。"""
        assert IndexParser._clean_region("北京四中") == "北京四中"
        assert IndexParser._clean_region("北京海淀区") == "海淀"

    def test_district_without_academic_year_range_unchanged(self):
        header = "2026海淀初三二模试卷&答案"
        info = IndexParser._parse_header(header)
        assert info["district"] == "海淀"

    def test_district_after_academic_year_degree_spelling(self):
        # 「学年度」也是站点写法之一，不能把「度」留在区县里（度海淀）
        header = "2024-2025学年度海淀区初三期末试卷"
        info = IndexParser._parse_header(header)
        assert info["district"] == "海淀"
        assert info["grade"] == "初三"
        assert info["exam_type"] == "期末"

    def test_district_strips_semester_marker_after_academic_year(self):
        header = "2025-2026学年（上）海淀区初二期末试卷&答案汇总"
        info = IndexParser._parse_header(header)
        assert info["district"] == "海淀"

    def test_district_trailing_qu_stripped_for_both_spellings(self):
        """带「区」与不带「区」的表头必须落到同一个区县值（精确匹配的 --district 才能命中）。"""
        with_qu = IndexParser._parse_header("海淀区2024-2025学年初三（上）期末考试卷和答案汇总")
        without_qu = IndexParser._parse_header("2026海淀初三二模试卷&答案")
        assert with_qu["district"] == without_qu["district"] == "海淀"
