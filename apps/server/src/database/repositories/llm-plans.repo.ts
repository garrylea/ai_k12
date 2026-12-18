import { Injectable, Inject } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { encryptApiKey, decryptApiKey } from '../../common/utils/api-key-crypto.js';

export interface LlmPlanModel {
  id: number;
  modelId: string;
  modelKey: string | null;
  isDefault: boolean;
  isLabelDefault: boolean;
  isEnabled: boolean;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
}

export interface LlmPlan {
  id: number;
  planKey: string;
  vendor: string;
  displayName: string;
  planType: string;
  protocol: string;
  providerType: string;
  baseUrl: string;
  apiKey: string;
  priority: number;
  isEnabled: boolean;
  source: string | null;
  notes: string | null;
  models: LlmPlanModel[];
}

export interface LlmPlanWithModel extends LlmPlan {
  model: LlmPlanModel;
}

interface LlmPlanRow extends RowDataPacket {
  id: number; plan_key: string; vendor: string; display_name: string;
  plan_type: string; protocol: string; provider_type: string; base_url: string;
  api_key: string; priority: number; is_enabled: number;
  source: string | null; notes: string | null;
}

interface LlmPlanModelRow extends RowDataPacket {
  id: number; plan_id: number; model_id: string; model_key: string | null;
  is_default: number; is_label_default: number; is_enabled: number;
  last_test_at: Date | string | null; last_test_ok: number | null; last_test_message: string | null;
}

interface LlmPlanModelWithPlanRow extends LlmPlanModelRow {
  plan_key: string; protocol: string; provider_type: string; base_url: string; api_key: string;
}

export interface LlmPlanCreateInput {
  planKey: string; vendor: string; displayName: string; planType: string;
  protocol: string; providerType: string; baseUrl: string; apiKey: string;
  priority?: number; notes?: string | null; isEnabled?: boolean;
}

export interface LlmPlanPatch {
  vendor?: string; displayName?: string; planType?: string;
  protocol?: string; providerType?: string; baseUrl?: string; apiKey?: string;
  priority?: number; notes?: string | null;
}

export interface LlmPlanModelPatch {
  modelKey?: string | null;
  isEnabled?: boolean;
}

@Injectable()
export class LlmPlansRepository {
  constructor(@Inject('DATABASE_POOL') private pool: Pool) {}

  async listAll(): Promise<LlmPlan[]> {
    const [planRows] = await this.pool.execute<LlmPlanRow[]>(
      'SELECT * FROM llm_plans ORDER BY vendor, plan_key, id');
    const [modelRows] = await this.pool.execute<LlmPlanModelRow[]>(
      'SELECT * FROM llm_plan_models ORDER BY model_id, id');
    const byPlan = new Map<number, LlmPlanModel[]>();
    for (const m of modelRows) {
      const list = byPlan.get(m.plan_id) ?? [];
      list.push(this.mapModelRow(m));
      byPlan.set(m.plan_id, list);
    }
    return planRows.map((r) => this.mapPlan(r, byPlan.get(r.id) ?? []));
  }

  async findByKey(planKey: string): Promise<LlmPlan | null> {
    const [rows] = await this.pool.execute<LlmPlanRow[]>(
      'SELECT * FROM llm_plans WHERE plan_key = ?', [planKey]);
    if (rows.length === 0) return null;
    const plan = this.mapPlan(rows[0], []);
    const [models] = await this.pool.execute<LlmPlanModelRow[]>(
      'SELECT * FROM llm_plan_models WHERE plan_id = ? ORDER BY model_id, id', [plan.id]);
    plan.models = models.map((m) => this.mapModelRow(m));
    return plan;
  }

  async findModelById(id: number): Promise<LlmPlanWithModel | null> {
    const [rows] = await this.pool.execute<LlmPlanModelWithPlanRow[]>(
      `SELECT pm.*, p.plan_key, p.protocol, p.provider_type, p.base_url, p.api_key
       FROM llm_plan_models pm JOIN llm_plans p ON p.id = pm.plan_id
       WHERE pm.id = ?`, [id]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.plan_id, planKey: r.plan_key, vendor: '', displayName: '',
      planType: '', protocol: r.protocol, providerType: r.provider_type,
      baseUrl: r.base_url, apiKey: decryptApiKey(r.api_key), priority: 0,
      isEnabled: true, source: null, notes: null, models: [],
      model: this.mapModelRow(r),
    };
  }

  async findModelByPlanAndModelId(planId: number, modelId: string): Promise<LlmPlanModel | null> {
    const [rows] = await this.pool.execute<LlmPlanModelRow[]>(
      'SELECT * FROM llm_plan_models WHERE plan_id = ? AND model_id = ?', [planId, modelId]);
    if (rows.length === 0) return null;
    return this.mapModelRow(rows[0]);
  }

  async create(data: LlmPlanCreateInput): Promise<void> {
    await this.pool.execute(
      `INSERT INTO llm_plans
       (plan_key, vendor, display_name, plan_type, protocol, provider_type,
        base_url, api_key, priority, is_enabled, source, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)`,
      [data.planKey, data.vendor, data.displayName, data.planType, data.protocol,
       data.providerType, data.baseUrl, encryptApiKey(data.apiKey),
       data.priority ?? 100, data.isEnabled === false ? 0 : 1, data.notes ?? null]);
  }

  async update(planKey: string, data: LlmPlanPatch): Promise<void> {
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    if (data.vendor !== undefined) { sets.push('vendor = ?'); args.push(data.vendor); }
    if (data.displayName !== undefined) { sets.push('display_name = ?'); args.push(data.displayName); }
    if (data.planType !== undefined) { sets.push('plan_type = ?'); args.push(data.planType); }
    if (data.protocol !== undefined) { sets.push('protocol = ?'); args.push(data.protocol); }
    if (data.providerType !== undefined) { sets.push('provider_type = ?'); args.push(data.providerType); }
    if (data.baseUrl !== undefined) { sets.push('base_url = ?'); args.push(data.baseUrl); }
    if (data.apiKey !== undefined && data.apiKey !== '') {
      sets.push('api_key = ?'); args.push(encryptApiKey(data.apiKey));
    }
    if (data.priority !== undefined) { sets.push('priority = ?'); args.push(data.priority); }
    if (data.notes !== undefined) { sets.push('notes = ?'); args.push(data.notes); }
    if (sets.length === 0) return;
    sets.push('updated_at = CURRENT_TIMESTAMP(3)');
    args.push(planKey);
    await this.pool.execute(`UPDATE llm_plans SET ${sets.join(', ')} WHERE plan_key = ?`, args);
  }

  async setEnabled(planKey: string, enabled: boolean): Promise<void> {
    await this.pool.execute(
      'UPDATE llm_plans SET is_enabled = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE plan_key = ?',
      [enabled ? 1 : 0, planKey]);
  }

  async remove(planKey: string): Promise<void> {
    await this.pool.execute('DELETE FROM llm_plans WHERE plan_key = ?', [planKey]);
  }

  async addModel(planId: number, modelId: string, modelKey: string | null): Promise<void> {
    await this.pool.execute(
      'INSERT INTO llm_plan_models (plan_id, model_id, model_key) VALUES (?, ?, ?)',
      [planId, modelId, modelKey]);
  }

  async updateModel(id: number, data: LlmPlanModelPatch): Promise<void> {
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    if (data.modelKey !== undefined) { sets.push('model_key = ?'); args.push(data.modelKey); }
    if (data.isEnabled !== undefined) { sets.push('is_enabled = ?'); args.push(data.isEnabled ? 1 : 0); }
    if (sets.length === 0) return;
    sets.push('updated_at = CURRENT_TIMESTAMP(3)');
    args.push(id);
    await this.pool.execute(`UPDATE llm_plan_models SET ${sets.join(', ')} WHERE id = ?`, args);
  }

  async removeModel(id: number): Promise<void> {
    await this.pool.execute('DELETE FROM llm_plan_models WHERE id = ?', [id]);
  }

  async updateModelTest(id: number, ok: boolean, message: string): Promise<void> {
    await this.pool.execute(
      `UPDATE llm_plan_models
       SET last_test_at = CURRENT_TIMESTAMP(3), last_test_ok = ?, last_test_message = ?,
           updated_at = updated_at
       WHERE id = ?`,
      [ok ? 1 : 0, message.slice(0, 500), id]);
  }

  /** label_model_tags.py 默认模型全局唯一：事务内清其他行再置当前行。 */
  async setLabelDefault(id: number): Promise<boolean> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute<LlmPlanModelRow[]>(
        'SELECT id FROM llm_plan_models WHERE id = ? FOR UPDATE', [id]);
      if (rows.length === 0) {
        await conn.rollback();
        return false;
      }
      await conn.execute(
        'UPDATE llm_plan_models SET is_label_default = 0 WHERE is_label_default = 1');
      await conn.execute(
        'UPDATE llm_plan_models SET is_label_default = 1, updated_at = updated_at WHERE id = ?',
        [id]);
      await conn.commit();
      return true;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  /** 同名模型全局至多一个默认渠道：事务内先清同 model_id 的其他行，再置当前行为默认。 */
  async setDefault(id: number): Promise<boolean> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute<LlmPlanModelRow[]>(
        'SELECT id, model_id FROM llm_plan_models WHERE id = ? FOR UPDATE', [id]);
      if (rows.length === 0) {
        await conn.rollback();
        return false;
      }
      await conn.execute(
        'UPDATE llm_plan_models SET is_default = 0 WHERE model_id = ? AND is_default = 1',
        [rows[0].model_id]);
      await conn.execute(
        'UPDATE llm_plan_models SET is_default = 1, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
        [id]);
      await conn.commit();
      return true;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  private mapModelRow(r: LlmPlanModelRow): LlmPlanModel {
    return {
      id: r.id, modelId: r.model_id, modelKey: r.model_key,
      isDefault: r.is_default === 1, isLabelDefault: r.is_label_default === 1,
      isEnabled: r.is_enabled === 1,
      lastTestAt: r.last_test_at ? new Date(r.last_test_at).toISOString() : null,
      lastTestOk: r.last_test_ok === null ? null : r.last_test_ok === 1,
      lastTestMessage: r.last_test_message,
    };
  }

  private mapPlan(r: LlmPlanRow, models: LlmPlanModel[]): LlmPlan {
    return {
      id: r.id, planKey: r.plan_key, vendor: r.vendor, displayName: r.display_name,
      planType: r.plan_type, protocol: r.protocol, providerType: r.provider_type,
      baseUrl: r.base_url, apiKey: decryptApiKey(r.api_key), priority: r.priority,
      isEnabled: r.is_enabled === 1, source: r.source, notes: r.notes, models,
    };
  }
}
