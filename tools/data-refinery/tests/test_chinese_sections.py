from chinese_sections import title_to_category, rule_genre, SECTION_CATEGORIES, BLOCK_LABELS


def test_title_basic_variants():
    assert title_to_category("一、基础·运用（共 13 分）") == "basic"
    assert title_to_category("一、基础 · 运用") == "basic"


def test_title_classical_synonyms():
    assert title_to_category("二、古诗文阅读（共17分）") == "classical"
    assert title_to_category("二、文言文阅读") == "classical"
    assert title_to_category("二、古诗鉴赏") == "classical"


def test_title_famous_works():
    assert title_to_category("三、名著阅读（5分）") == "famous_works"
    assert title_to_category("三、整本书阅读") == "famous_works"


def test_title_reading_and_writing():
    assert title_to_category("四、现代文阅读（共25分）") == "reading"
    assert title_to_category("五、写作（40分）") == "writing"
    assert title_to_category("五、作文（40分）") == "writing"


def test_title_unknown_returns_none():
    assert title_to_category("六、综合性学习") is None
    assert title_to_category("22.评分标准") is None


def test_accumulation_not_a_trigger():
    # 「积累与运用」只是知识点树名，实测 0 份卷用作大题标题；不作 basic 触发词
    assert title_to_category("一、积累与运用") is None


def test_rule_genre_multi_material():
    assert rule_genre("材料一\n……\n材料二\n……\n材料三\n……") == "non_continuous"


def test_rule_genre_argumentative():
    assert rule_genre("本文的中心论点是……首先论证……其次……综上所述") == "argumentative"


def test_rule_genre_narrative():
    assert rule_genre("那年冬天，父亲背着我走过那条泥泞的小路……") == "narrative"


def test_rule_genre_uncertain_returns_none():
    assert rule_genre("短文本") is None


def test_block_labels_cover_six():
    assert set(BLOCK_LABELS) == set(SECTION_CATEGORIES)
    assert BLOCK_LABELS["non_continuous"] == "非连续文本"