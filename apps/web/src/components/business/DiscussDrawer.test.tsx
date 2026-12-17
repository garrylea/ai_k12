import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TutorStreamRequest } from '@/services/api';
import { DiscussDrawer } from './DiscussDrawer';
import { usePracticeStore } from '@/store/practiceStore';

const apiMock = vi.hoisted(() => ({
  getTutorModelOptions: vi.fn(),
  createConversation: vi.fn(),
  getMessages: vi.fn(),
  streamTutorEvents: vi.fn(),
  tutor: vi.fn(),
  deleteMessage: vi.fn(),
  startDiscuss: vi.fn(),
  startCardDiscuss: vi.fn(),
}));

vi.mock('@/services/api', () => apiMock);

// jsdom 未实现 scrollIntoView（DiscussChat 消息更新时滚到底部）。
Element.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  usePracticeStore.setState({ discussDialogues: {} });
});

function renderDrawer() {
  apiMock.createConversation.mockResolvedValue({ id: 7 });
  apiMock.getMessages.mockResolvedValue([]);
  return render(
    <DiscussDrawer
      mode="training"
      questionText="解方程 2x+3=7"
      questionId={42}
      onClose={() => {}}
    />,
  );
}

describe('DiscussDrawer · AI 讲一讲模型选择', () => {
  it('本地模型不可用时不显示「本地模型」按钮，只保留云端模型', async () => {
    apiMock.getTutorModelOptions.mockResolvedValue({ localAvailable: false, localModelLabel: 'local（Qwen3.8-27B）' });
    renderDrawer();

    expect(await screen.findByRole('button', { name: '云端模型' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '本地模型' })).not.toBeInTheDocument();
  });

  it('选本地模型后不可用：报具体模型名并弹窗确认；确认后带 retry=true 切云端重试且不重复用户消息', async () => {
    const user = userEvent.setup();
    apiMock.getTutorModelOptions.mockResolvedValue({ localAvailable: true, localModelLabel: 'local（Qwen3.8-27B）' });
    const calls: TutorStreamRequest[] = [];
    apiMock.streamTutorEvents.mockImplementation(async function* (req: TutorStreamRequest) {
      calls.push(req);
      if (req.modelMode === 'local') {
        yield {
          type: 'error', code: 5000, retryable: true,
          message: '目前模型 local（Qwen3.8-27B） 不可用，请联系运营人员处理（AI 服务异常，请稍后重试）',
        };
        return;
      }
      yield { type: 'content', delta: '云端讲一讲回答' };
      yield { type: 'done' };
    });
    renderDrawer();

    await user.click(await screen.findByRole('button', { name: '本地模型' }));
    const input = await screen.findByPlaceholderText('说说你的想法或卡在哪里…');
    await user.type(input, '这题怎么解');
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByText(/目前模型 local（Qwen3\.8-27B） 不可用/)).toBeInTheDocument();
    expect(await screen.findByText('本地模型不可用，是否使用云端模型？')).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ modelMode: 'local', dialogueId: '7' });

    await user.click(screen.getByRole('button', { name: '使用云端模型' }));

    expect(await screen.findByText('云端讲一讲回答')).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ modelMode: 'cloud', dialogueId: '7', message: '这题怎么解', retry: true });
    // 重试不重复追加用户气泡
    expect(screen.getAllByText('这题怎么解')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('本地模型不可用，是否使用云端模型？')).not.toBeInTheDocument());
  });
});
