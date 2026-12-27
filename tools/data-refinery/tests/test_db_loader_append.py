"""db_loader.append_questions_to_paper：题号偏移/小问共号/重复保护/不改原卷。"""

from types import SimpleNamespace

from db_loader import DbLoader, content_hash


class FakeLoader:
    def __init__(self, *, existing_hashes=(), base=(10, 10, 3), count_after=15,
                 reusable=None, kp_map=None):
        loader = DbLoader.__new__(DbLoader)
        self.loader = loader
        self.queries = []
        self.execs = []
        self.commits = 0
        self.count_after = count_after
        self.reusable = reusable or {}
        self._insert_id = 1000
        existing = list(existing_hashes)
        kp_map = kp_map if kp_map is not None else [(1, 1, "M01")]

        def query(sql, args=None):
            self.queries.append((sql, args))
            if "SELECT q.content_hash FROM paper_questions" in sql:
                return [(h,) for h in existing]
            if "COALESCE(MAX(COALESCE(pq.group_order" in sql:
                return [base]
            if "FROM knowledge_points" in sql:
                return kp_map
            if "SELECT id FROM subjects WHERE code" in sql:
                return [(1,)]
            if "SELECT LAST_INSERT_ID()" in sql:
                self._insert_id += 1
                return [(self._insert_id,)]
            if "SELECT COUNT(*) FROM paper_questions WHERE paper_id" in sql:
                return [(self.count_after,)]
            if "GROUP BY pq.question_no, q.sub_no" in sql:
                return []
            raise AssertionError(f"unexpected query: {sql}")

        def ex(sql, args=None):
            self.execs.append((sql, args))
            return 1

        loader._query = query
        loader._exec = ex
        loader._conn = SimpleNamespace(commit=self._commit)
        loader._subj_code = {}
        loader._reusable_question = lambda chash, opts: self.reusable.get(chash)

    def _commit(self):
        self.commits += 1


def _q(content, **kw):
    q = {"subject_id": "math", "type": "choice", "difficulty": 1,
         "content": content, "answer": "A", "source": "新自建卷"}
    q.update(kw)
    return q


def _inserts(fake, table):
    return [a for sql, a in fake.execs if f"INTO {table}" in sql]


def test_append_numbering_and_fields():
    fake = FakeLoader(base=(10, 10, 3), count_after=16)
    qs = [
        _q("q1", group_order=5, group_id="一", knowledge_points=["M01"]),
        _q("q2(1)", group_order=6, sub_no=1),
        _q("q2(2)", group_order=6, sub_no=2),
    ]
    res = fake.loader.append_questions_to_paper(
        qs, paper_id=9, source="目标卷", paper_year=2026,
        paper_grade_band="junior",
    )
    assert res["appended"] == 3 and res["new_questions"] == 3
    assert res["reused"] == 0 and res["total"] == 16
    rows = _inserts(fake, "questions")
    assert len(rows) == 3
    # (subject_id, group_id, group_order, sub_no, ..., grade_band, source, source_year, ...)
    assert rows[0][1] == "追加:一"
    assert rows[0][14] == "junior"
    assert rows[0][15] == "目标卷"
    assert rows[0][16] == 2026
    assert rows[1][1] is None
    pqs = _inserts(fake, "paper_questions")
    # (paper_id, question_id, question_no, group_id, group_order)
    assert [r[2] for r in pqs] == [15, 16, 16]
    assert [r[4] for r in pqs] == [15, 16, 16]
    assert [r[3] for r in pqs] == ["追加:一", None, None]
    assert any("UPDATE exam_papers SET question_count" in sql and args == (16, 9)
               for sql, args in fake.execs)
    assert fake.commits == 1
    assert not any("DELETE FROM paper_questions" in sql for sql, _ in fake.execs)
    assert not any("ROW_NUMBER" in sql for sql, _ in fake.queries)
    assert not any("UPDATE questions" in sql for sql, _ in fake.execs)


def test_fallback_offset_avoids_all_original_numbers():
    fake = FakeLoader(base=(10, 10, 3), count_after=6)
    qs = [
        _q("a", group_order=2),
        _q("b"),
        _q("c", group_order=3),
    ]
    res = fake.loader.append_questions_to_paper(qs, paper_id=9, source="目标卷")
    assert res["appended"] == 3
    pqs = _inserts(fake, "paper_questions")
    assert [r[2] for r in pqs] == [12, 11, 13]
    assert [r[4] for r in pqs] == [12, 11, 13]


def test_skip_existing_and_batch_duplicate_and_reuse():
    existing = content_hash("已在卷内", None, None, None)
    reuse_hash = content_hash("复用题", None, None, None)
    fake = FakeLoader(existing_hashes=[existing], base=(10, 10, 3),
                      count_after=5, reusable={reuse_hash: 555})
    qs = [
        _q("已在卷内", group_order=1),
        _q("新题", group_order=2),
        _q("新题", group_order=3),          # 批内重复 → skip
        _q("复用题", group_order=4),
    ]
    res = fake.loader.append_questions_to_paper(qs, paper_id=9, source="目标卷")
    assert res["skipped"] == 2
    assert res["new_questions"] == 1 and res["reused"] == 1
    assert res["appended"] == 2
    assert len(_inserts(fake, "questions")) == 1
    pqs = _inserts(fake, "paper_questions")
    assert [(r[1], r[2]) for r in pqs] == [(1001, 12), (555, 14)]


def test_dry_run_no_writes_and_returns_plan():
    existing = content_hash("已在卷内", None, None, None)
    fake = FakeLoader(existing_hashes=[existing], base=(10, 10, 3), count_after=3)
    qs = [_q("已在卷内", group_order=1), _q("新1", group_order=2),
          _q("新2(1)", group_order=3, sub_no=1),
          _q("新2(2)", group_order=3, sub_no=2, group_id="二")]
    res = fake.loader.append_questions_to_paper(
        qs, paper_id=9, source="目标卷", dry_run=True)
    assert fake.execs == [] and fake.commits == 0
    assert res["appended"] == 0 and res["new_questions"] == 0
    assert res["skipped"] == 1
    assert res["planned"] == 3 and res["total"] == 3
    assert [(p["question_no"], p["group_order"]) for p in res["plan"]] == [
        (12, 12), (13, 13), (13, 13)]
    assert res["plan"][2]["group_id"] == "追加:二"
