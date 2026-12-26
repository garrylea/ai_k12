import { describe, expect, it, vi } from 'vitest';
import { PaperPracticeController } from './paper-practice.controller.js';

const user = { sub: 7, role: 'student' } as any;

function makeController() {
  const service = {
    statuses: vi.fn().mockResolvedValue({ items: [] }),
    start: vi.fn().mockResolvedValue({ sessionId: 88 }),
    getSession: vi.fn().mockResolvedValue({ sessionId: 88 }),
    updateBatchSize: vi.fn().mockResolvedValue({ sessionId: 88 }),
    complete: vi.fn().mockResolvedValue({ completed: true }),
    recordCompletedBatch: vi.fn().mockResolvedValue({ recordId: 41, created: true }),
  };
  return { controller: new PaperPracticeController(service as any), service };
}

describe('PaperPracticeController', () => {
  it('rejects unsupported subjects before calling the service', async () => {
    const { controller, service } = makeController();

    await expect(controller.statuses(3, user)).rejects.toMatchObject({ status: 400 });

    expect(service.statuses).not.toHaveBeenCalled();
  });

  it('accepts chinese subjectId=2 for paper practice statuses', async () => {
    const { controller, service } = makeController();

    await expect(controller.statuses(2, user)).resolves.toEqual({ items: [] });
    expect(service.statuses).toHaveBeenCalledWith(7, 2);
  });

  it('accepts politics subjectId=9 for paper practice statuses', async () => {
    const { controller, service } = makeController();

    await expect(controller.statuses(9, user)).resolves.toEqual({ items: [] });
    expect(service.statuses).toHaveBeenCalledWith(7, 9);
  });

  it('rejects batch sizes outside 1, 2, 3', async () => {
    const { controller, service } = makeController();

    await expect(controller.start({ paperId: 12, batchSize: 4 } as any, user))
      .rejects.toMatchObject({ status: 400 });

    expect(service.start).not.toHaveBeenCalled();
  });

  it('passes the authenticated student id to the service', async () => {
    const { controller, service } = makeController();

    await expect(controller.start({ paperId: 12, batchSize: 2 }, user))
      .resolves.toEqual({ sessionId: 88 });

    expect(service.start).toHaveBeenCalledWith(7, { paperId: 12, batchSize: 2 });
  });

  it('completes only the authenticated student session', async () => {
    const { controller, service } = makeController();

    await expect(controller.complete(88, user)).resolves.toEqual({ completed: true });

    expect(service.complete).toHaveBeenCalledWith(7, 88);
  });

  it('records a completed group for the authenticated student', async () => {
    const { controller, service } = makeController();

    await expect(controller.recordGroup(88, { questionIds: [100, 101] }, user))
      .resolves.toEqual({ recordId: 41, created: true });

    expect(service.recordCompletedBatch).toHaveBeenCalledWith(7, 88, [100, 101]);
  });

  it('rejects malformed group question ids before calling the service', async () => {
    const { controller, service } = makeController();

    await expect(controller.recordGroup(88, { questionIds: [100, 0] }, user))
      .rejects.toMatchObject({ status: 400 });

    expect(service.recordCompletedBatch).not.toHaveBeenCalled();
  });
});
