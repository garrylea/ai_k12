import { useState } from 'react';
import { useTutorModelAvailability } from '@/hooks/useTutorModelAvailability';
import AuxiliaryLayout from '@/components/business/AuxiliaryLayout';
import ConversationList from '@/components/business/ConversationList';
import AuxChatPanel from '@/components/business/AuxChatPanel';
import AuxInputBar from '@/components/business/AuxInputBar';
import { BackButton, LogoutButton } from '@/components/base';
import { UserBadge } from '@/components/business';
import { useAuxiliaryStore } from '@/store/auxiliaryStore';
import { useChatStore } from '@/store/chatStore';
import { useAuxChat } from '@/hooks/useAuxChat';
import { CloudSwitchConfirmModal, TutorModelButtons } from '@/components/business/TutorModelChooser';
import type { TutorModelMode } from '@/services/api';
import { getAuthItem } from '@/services/authStorage';

const PlusIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className="w-4 h-4"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export default function AuxiliaryHomePage() {
  const { currentDialogueId, setCurrentDialogueId } = useAuxiliaryStore();
  const { messages, reset, isStreaming } = useChatStore();
  const [modelChoice, setModelChoice] = useState<TutorModelMode | null>(null);
  const modelOptions = useTutorModelAvailability();
  const { send, stop, retry, isLoadingHistory, deleteMsg, confirmCloud, confirmUseCloud, cancelCloudConfirm } =
    useAuxChat(currentDialogueId ?? 0, { modelMode: modelChoice ?? 'cloud' });

  // 已够轮次（≥2 条 assistant 回复）时，输入框提示可用关键词直接要「答案+思路+解析」。
  // 阈值与后端 fallback.yaml.fallback.detailedExplanationAfterRounds（默认 2）对齐。
  const showAnswerHint = messages.filter((m) => m.role === 'assistant').length >= 2;

  const username = getAuthItem('username') ?? '同学';

  const handleNewQuestion = () => {
    reset();
    setCurrentDialogueId(null);
  };

  const sidebar = (
    <>
      {/* 顶部：返回入口 + 新问题 */}
      <div className="p-4 border-b border-[#E5E5E5] flex flex-col items-start gap-3">
        <BackButton to="/student/entry" label="返回辅学入口" />
        <button
          onClick={handleNewQuestion}
          className="w-full px-4 py-2.5 rounded-xl bg-[#FF6B00] text-white font-bold flex items-center justify-center gap-2 hover:opacity-90 transition"
        >
          <PlusIcon /> 新问题
        </button>
      </div>

      {/* 中间：历史会话列表 */}
      <div className="flex-1 overflow-hidden flex flex-col">
        <ConversationList />
      </div>

      {/* 底部：用户状态（段位入口）+ 退出 */}
      <div className="p-4 border-t border-[#E5E5E5] flex items-center justify-between">
        <UserBadge username={username} />
        <LogoutButton onLogout={() => { reset(); setCurrentDialogueId(null); }} />
      </div>
    </>
  );

  return (
    <AuxiliaryLayout sidebar={sidebar}>
      {modelChoice === null ? (
        <div className="flex-1 flex items-center justify-center px-6">
          {modelOptions.loading ? (
            <span className="text-sm text-[var(--text-tertiary)]">加载中…</span>
          ) : (
            <TutorModelButtons localAvailable={modelOptions.localAvailable} onSelect={setModelChoice} />
          )}
        </div>
      ) : messages.length === 0 && !currentDialogueId ? (
        // 初始态：输入框居中
        <div className="flex-1 flex flex-col items-center justify-center px-6 pb-10">
          <h2 className="text-2xl sm:text-3xl font-bold text-[#1D1D1F] mb-2">
            今天想探索什么？
          </h2>
          <p className="text-sm text-[#86868B] mb-8">
            输入数学问题，或粘贴题目图片
          </p>
          <div className="w-full max-w-2xl">
            <AuxInputBar onSend={send} onStop={stop} isStreaming={isStreaming} showAnswerHint={showAnswerHint} />
          </div>
        </div>
      ) : (
        // 对话态：对话窗口 + 底部输入框
        <>
          <AuxChatPanel isLoadingHistory={isLoadingHistory} onRetry={retry} onDelete={deleteMsg} />
          <div className="px-6 pb-6 pt-4 bg-white border-t border-[#E5E5E5]">
            <AuxInputBar key={currentDialogueId ?? 'new'} onSend={send} onStop={stop} isStreaming={isStreaming} showAnswerHint={showAnswerHint} />
          </div>
        </>
      )}
      <CloudSwitchConfirmModal
        open={confirmCloud}
        onConfirm={confirmUseCloud}
        onCancel={cancelCloudConfirm}
      />
    </AuxiliaryLayout>
  );
}
