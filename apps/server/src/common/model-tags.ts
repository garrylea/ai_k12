/**
 * 数学题中考模型标签：大类/模型枚举（教研人工编辑校验 + tag-options 下发）。
 *
 * 与 tools/data-refinery/src/model_tags.py 的 CATEGORY_NAMES / MODEL_NAMES 保持一致；
 * 新增模型需两边同步（Python 侧是自动打标与 prompt 枚举的真源）。
 */
export interface ModelTagModelOption {
  model: string;
  modelName: string;
}

export interface ModelTagCategoryOption {
  category: string;
  categoryName: string;
  /** 模型驱动类（几何综合/圆综/最值问题）必须给具体模型，不允许 model=''。 */
  modelDriven: boolean;
  models: readonly ModelTagModelOption[];
}

export const MODEL_TAG_CATEGORIES: readonly ModelTagCategoryOption[] = [
  {
    category: 'new_definition',
    categoryName: '新定义',
    modelDriven: false,
    models: [
      { model: 'algebra_new_definition', modelName: '代数新定义' },
      { model: 'coordinate_new_definition', modelName: '坐标新定义' },
      { model: 'geometry_new_definition', modelName: '几何新定义' },
    ],
  },
  {
    category: 'geometry_synthesis',
    categoryName: '几何综合',
    modelDriven: true,
    models: [
      { model: 'median_doubling', modelName: '倍长中线' },
      { model: 'segment_cut_extend', modelName: '截长补短' },
      { model: 'hand_in_hand', modelName: '手拉手（旋转全等）' },
      { model: 'half_angle', modelName: '半角模型' },
      { model: 'three_equal_angles', modelName: '一线三等角' },
      { model: 'rotation_similarity', modelName: '旋转相似' },
      { model: 'midpoint_model', modelName: '中点模型' },
      { model: 'angle_bisector', modelName: '角平分线模型' },
      { model: 'isosceles_construction', modelName: '等腰/等边构造' },
      { model: 'translation_construction', modelName: '平移构造' },
      { model: 'axisymmetry_construction', modelName: '轴对称构造' },
      { model: 'area_method', modelName: '面积法' },
    ],
  },
  {
    category: 'circle_synthesis',
    categoryName: '圆综',
    modelDriven: true,
    models: [
      { model: 'tangent', modelName: '切线判定与性质' },
      { model: 'perpendicular_chord', modelName: '垂径定理' },
      { model: 'inscribed_angle', modelName: '圆周角与圆内接四边形' },
      { model: 'similarity_trig', modelName: '相似与三角函数' },
    ],
  },
  {
    category: 'extremum',
    categoryName: '最值问题',
    modelDriven: true,
    models: [
      { model: 'point_circle_extremum', modelName: '点圆最值' },
      { model: 'general_drinking_horse', modelName: '将军饮马（轴对称最值）' },
      { model: 'apollonius_circle', modelName: '阿氏圆' },
      { model: 'hu_bu_gui', modelName: '胡不归' },
      { model: 'guadou_principle', modelName: '瓜豆原理' },
      { model: 'hidden_circle', modelName: '隐圆（定弦定角/四点共圆）' },
    ],
  },
  {
    category: 'algebra_synthesis',
    categoryName: '代数综合',
    modelDriven: false,
    models: [
      { model: 'quadratic_equation', modelName: '二次函数与方程' },
      { model: 'parameter_discussion', modelName: '含参讨论' },
      { model: 'vieta', modelName: '根与系数关系' },
    ],
  },
  {
    category: 'function_graph',
    categoryName: '函数与图象',
    modelDriven: false,
    models: [
      { model: 'basic_graphs', modelName: '一次/反比例/二次图象' },
      { model: 'graph_transform', modelName: '图象变换' },
      { model: 'graph_inequality', modelName: '图象与不等式' },
    ],
  },
  {
    category: 'stats_probability',
    categoryName: '统计与概率',
    modelDriven: false,
    models: [
      { model: 'data_representatives', modelName: '数据代表数' },
      { model: 'variance', modelName: '方差' },
      { model: 'probability_calc', modelName: '概率计算' },
      { model: 'statistical_charts', modelName: '统计图表' },
    ],
  },
  {
    category: 'application',
    categoryName: '实际应用',
    modelDriven: false,
    models: [
      { model: 'equation_modeling', modelName: '方程建模' },
      { model: 'inequality_modeling', modelName: '不等式建模' },
      { model: 'function_modeling', modelName: '函数建模' },
    ],
  },
];

export const MAX_MODEL_TAG_CATEGORIES = 2;
export const MAX_MODEL_TAGS = 3;
export const MODEL_TAG_SUBJECT_ID_MATH = 1;
