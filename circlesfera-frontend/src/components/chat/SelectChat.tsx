import { useTranslation } from 'react-i18next';
import { EmptyState } from '../ErrorEmptyStates';

export default function SelectChat() {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col items-center justify-center h-full bg-transparent relative overflow-hidden px-4">
      <EmptyState
        icon="comments"
        title={t('chat.your_messages')}
        message={t('chat.select_chat_desc')}
      />
    </div>
  );
}
