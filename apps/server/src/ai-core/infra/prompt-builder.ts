import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import Mustache from 'mustache';
import type { PromptBuildRequest, PromptBuildResult, ChatMessage, CapabilityType, Track, ExplanationMode, Message } from '../types.js';
import { contentToText } from '../types.js';

export class PromptBuilder {
  private templateCache = new Map<string, string>();
  private basePath: string;

  constructor(basePath: string) {
    this.basePath = basePath;
  }

  async build(request: PromptBuildRequest): Promise<PromptBuildResult> {
    const templatePath = this.resolveTemplatePath(request.capability, request.subject, request.track, request.questionType, request.mode, request.explanationTemplate);
    const template = await this.loadTemplate(templatePath);

    // Extract frontmatter version
    const versionMatch = template.match(/^---\nversion:\s*"([^"]+)"[\s\S]*?---\n/);
    const templateVersion = versionMatch ? versionMatch[1] : 'unknown';
    const bodyOnly = template.replace(/^---[\s\S]*?---\n/, '');

    // Load and merge partials
    const partials = await this.loadPartials(bodyOnly);

    // Render with Mustache. Spread customVariables onto the view so template
    // references like {{maxScore}} resolve (they live under context.customVariables,
    // not as top-level context keys). Disable HTML escaping: these are LLM prompts
    // (plain text/markdown), not HTML, so characters like = < > & in math content
    // must be preserved verbatim (default Mustache would turn "x=3" into "x&#x3D;3").
    //
    // Task 14a: dialogueHistory messages may have array content (image_url parts).
    // Mustache would toString the array (wrong); coerce to text-only before rendering.
    const dialogueHistoryText: Message[] | undefined = request.context.dialogueHistory
      ? request.context.dialogueHistory.map(m => ({
          role: m.role,
          content: contentToText(m.content),
        }))
      : undefined;
    const view = {
      ...request.context,
      dialogueHistory: dialogueHistoryText,
      ...(request.context.customVariables ?? {}),
    };
    const rendered = Mustache.render(bodyOnly, view, partials, {
      escape: (value: unknown) => (value == null ? '' : String(value)),
    });

    // Build messages array. Pass dialogueHistory as-is (always text from DB)
    // for the LLM API. The text-coerced version above is only for Mustache rendering.
    const messages = this.buildMessages(rendered, request.context.dialogueHistory as ChatMessage[] | undefined);

    // Estimate tokens (rough: 1 token ≈ 2 chars for Chinese). Use text length
    // for array content (image parts don't count toward text token budget).
    const totalChars = messages.reduce((sum, m) => sum + contentToText(m.content).length, 0);
    const estimatedTokens = Math.ceil(totalChars / 2);

    return { messages, estimatedTokens, templateVersion };
  }

  private resolveTemplatePath(capability: CapabilityType, subject: string, track?: Track, questionType?: string, mode?: ExplanationMode, explanationTemplate?: 'chinese_narrative' | 'chinese_non_continuous' | 'chinese_argumentative'): string {
    if (capability === 'tutoring') {
      return `tutoring/${subject}/${track ?? 'auxiliary'}.md`;
    }
    if (capability === 'grading') {
      if (questionType === 'proof') return `grading/math-proof.md`;
      if (questionType === 'calculation') return `grading/math-calculation.md`;
      return `grading/${subject}-reading.md`;
    }
    if (capability === 'judgment') {
      // 数学走原有模板；语文/英语/物化道按学科走通用判题模板（2026-12-13）。
      if (subject === 'chinese') return 'judgment/chinese.md';
      if (subject === 'english') return 'judgment/english.md';
      // 道法简答题按标准答案采分点逐点核对（答对/缺少/错误）；
      // 物理/化学/道法按学科各自独立模板（2026-12-27 拆分原 judgment/general.md）。
      if (subject === 'politics' && questionType === 'short_answer') return 'judgment/politics.md';
      if (subject === 'physics') return 'judgment/physics.md';
      if (subject === 'chemistry') return 'judgment/chemistry.md';
      if (subject === 'politics') return 'judgment/politics-general.md';
      if (questionType === 'short_answer') return 'judgment/math-short-answer.md';
      if (questionType === 'proof') return `judgment/math-proof.md`;
      return `judgment/math-calculation.md`;
    }
    if (capability === 'explanation') {
      if (explanationTemplate === 'chinese_narrative') return `explanation/chinese-narrative.md`;
      if (explanationTemplate === 'chinese_non_continuous') return `explanation/chinese-non-continuous.md`;
      if (explanationTemplate === 'chinese_argumentative') return `explanation/chinese-argumentative.md`;
      if (mode === 'knowledge_retry') return `explanation/knowledge-retry.md`;
      if (mode === 'solution') return `explanation/solution.md`;
      return `explanation/error-analysis.md`;
    }
    if (capability === 'hint') {
      return `hint/${subject}.md`;
    }
    if (capability === 'variation') {
      // 2026-11-06：变式按学科分模板；数学沿用 generate.md（既有调用方零改动）。
      return subject === 'math' ? 'variation/generate.md' : `variation/${subject}.md`;
    }
    if (capability === 'analysis') {
      return `analytics/report.md`;
    }
    if (capability === 'fallback') {
      return `fallback/full-explanation.md`;
    }
    if (capability === 'dictation_feedback') {
      return `dictation/feedback.md`;
    }
    if (capability === 'interpretation_judge') {
      return `interpretation/judge.md`;
    }
    if (capability === 'chinese_meaning_judge') {
      return `meaning/judge.md`;
    }
    if (capability === 'english_word_judge') {
      // 两个判题模式（common 两档 / extended 三档）共用一份模板，靠 `{{#isExtended}}`
      // 分段——Mustache 没有字符串比较，所以由调用方显式传布尔标志，不在这里按 mode 分文件。
      return `english/word-judge.md`;
    }
    if (capability === 'structuring') {
      return `structuring/question.md`;
    }
    if (capability === 'freeform_split') return 'freeform/split.md';
    if (capability === 'freeform_judge') return 'freeform/judge.md';
    if (capability === 'freeform_tag') return 'freeform/tag.md';
    if (capability === 'freeform_tutor') {
      // 做题页按学科选模块：只认物理/化学，其余（含 chinese/politics）回落数学。
      const module = subject === 'physics' || subject === 'chemistry' ? subject : 'math';
      return `freeform/tutor/${module}.md`;
    }
    throw new Error(`Unknown capability: ${capability}`);
  }

  private async loadTemplate(relativePath: string): Promise<string> {
    if (this.templateCache.has(relativePath)) {
      return this.templateCache.get(relativePath)!;
    }

    const fullPath = resolve(this.basePath, relativePath);
    if (!existsSync(fullPath)) {
      throw new Error(`Template not found: ${relativePath} (looked in ${fullPath})`);
    }

    const content = readFileSync(fullPath, 'utf-8');
    this.templateCache.set(relativePath, content);
    return content;
  }

  private async loadPartials(template: string): Promise<Record<string, string>> {
    const partials: Record<string, string> = {};
    const partialRefs = template.matchAll(/\{\{>\s*([\w-]+)\s*\}\}/g);

    for (const match of partialRefs) {
      const name = match[1];
      if (!partials[name]) {
        const partialPath = `system/${name}.md`;
        try {
          partials[name] = this.stripFrontmatter(await this.loadTemplate(partialPath));
        } catch {
          console.warn(`[PromptBuilder] Partial not found: ${partialPath}`);
        }
      }
    }

    return partials;
  }

  private stripFrontmatter(template: string): string {
    return template.replace(/^---[\s\S]*?---\n/, '');
  }

  private buildMessages(rendered: string, dialogueHistory?: ChatMessage[]): ChatMessage[] {
    // Locate the two section markers by position instead of splitting on every
    // `## ` heading: injected content (MinerU markdown, question bodies) contains
    // its own `##` headings, and splitting on those silently truncated the text.
    const systemMarker = this.findSectionMarker(rendered, 'System Prompt');
    const userMarker = this.findSectionMarker(rendered, 'User Message');

    const messages: ChatMessage[] = [];

    if (systemMarker) {
      const end = userMarker && userMarker.start > systemMarker.bodyStart ? userMarker.start : rendered.length;
      messages.push({
        role: 'system',
        content: rendered.slice(systemMarker.bodyStart, end).trim(),
      });
    }

    if (dialogueHistory && dialogueHistory.length > 0) {
      messages.push(...dialogueHistory);
    }

    if (userMarker) {
      messages.push({
        role: 'user',
        content: rendered.slice(userMarker.bodyStart).trim(),
      });
    } else {
      messages.push({
        role: 'user',
        content: rendered.trim(),
      });
    }

    return messages;
  }

  /** Find a line-anchored `## <title>` heading; returns its offset and body start. */
  private findSectionMarker(rendered: string, title: string): { start: number; bodyStart: number } | undefined {
    const match = new RegExp(`^##\\s+${title}`, 'm').exec(rendered);
    if (!match) return undefined;
    return { start: match.index, bodyStart: match.index + match[0].length };
  }
}
