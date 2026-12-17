import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useDiscussChat } from './useDiscussChat';
import { DiscussChat } from '@/components/business/DiscussChat';
import { usePracticeStore } from '@/store/practiceStore';

const apiMock = vi.hoisted(() => ({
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

function Harness() {
  const chat = useDiscussChat({ mode: 'training', questionId: 42, questionText: '解方程 2x+3=7' });
  return (
    <DiscussChat
      messages={chat.messages}
      isStreaming={chat.isStreaming}
      isLoadingHistory={chat.isLoadingHistory}
      isStarting={chat.isStarting}
      error={chat.error}
      onSend={chat.send}
      onStop={chat.stop}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  usePracticeStore.setState({ discussDialogues: {} });
});

describe('useDiscussChat · AI 讲一讲模型错误文案', () => {
  it('error 事件带具体模型名时直接展示（不再只显示「[生成中断]」）', async () => {
    const user = userEvent.setup();
    apiMock.createConversation.mockResolvedValue({ id: 7 });
    apiMock.getMessages.mockResolvedValue([]);
    apiMock.streamTutorEvents.mockImplementation(async function* () {
      yield {
        type: 'error',
        code: 5000,
        message: '目前模型 qwen3.8-max 不可用，请联系运营人员处理（AI 服务异常，请稍后重试）',
        retryable: true,
      };
    });

    render(<Harness />);

    await waitFor(() => expect(apiMock.createConversation).toHaveBeenCalled());
    await user.type(screen.getByPlaceholderText('说说你的想法或卡在哪里…'), '这题怎么解');
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByText(/目前模型 qwen3\.8-max 不可用/)).toBeInTheDocument();
    expect(screen.getByText(/请联系运营人员处理/)).toBeInTheDocument();
    expect(screen.queryByText(/\[生成中断\]/)).not.toBeInTheDocument();
  });
});
