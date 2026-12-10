import { useEffect, useRef, useState } from 'react';
import { FileText, MessageSquare, Send, Trash2 } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import {
  TENDER_CHAT_QUESTION_MAX_CHARS,
  type TenderChatMessage,
  type TenderChatThread
} from '../../../shared/tenderChat';
import { Button, Chip, Dialog, EmptyState, FIELD_INPUT_CLASS, errorMessageOf } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';

interface TenderChatSectionProps {
  tender: Tender;
}

/**
 * The Chat tab: ask questions about this tender's documents. Each question is answered on its own
 * from the documents (earlier questions are not sent); answers are saved until "Clear chat".
 */
export function TenderChatSection({ tender }: TenderChatSectionProps) {
  const [messages, setMessages] = useState<TenderChatMessage[]>([]);
  const [hasDocuments, setHasDocuments] = useState((tender.cached_dossiers || []).length > 0);
  const [loaded, setLoaded] = useState(false);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const listEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    apiJson<TenderChatThread>(`/api/tenders/${encodeURIComponent(tender.id)}/chat`)
      .then(thread => {
        if (!active) return;
        setMessages(thread.messages || []);
        setHasDocuments(thread.hasDocuments);
      })
      .catch(err => active && setError(errorMessageOf(err, 'Could not load the chat.')))
      .finally(() => active && setLoaded(true));
    return () => {
      active = false;
    };
  }, [tender.id]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [messages.length, asking]);

  const ask = async () => {
    const text = question.trim();
    if (!text || asking) return;
    setAsking(true);
    setError(null);
    try {
      const res = await apiMutate<{ message: TenderChatMessage }>(
        `/api/tenders/${encodeURIComponent(tender.id)}/chat`,
        'POST',
        { question: text }
      );
      setMessages(prev => [...prev, res.message]);
      setQuestion('');
    } catch (err) {
      setError(errorMessageOf(err, 'Could not get an answer.'));
    } finally {
      setAsking(false);
    }
  };

  const clear = async () => {
    setConfirmClear(false);
    try {
      await apiMutate(`/api/tenders/${encodeURIComponent(tender.id)}/chat`, 'DELETE');
      setMessages([]);
    } catch (err) {
      setError(errorMessageOf(err, 'Could not clear the chat.'));
    }
  };

  if (loaded && !hasDocuments) {
    return (
      <EmptyState
        icon={<FileText size={28} aria-hidden="true" />}
        title="No documents to chat about yet"
        body="Fetch this tender's documents first. The chat answers only from them."
      />
    );
  }

  return (
    <section aria-label="Chat with this tender's documents" className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">
          Ask about this tender's documents. Each answer cites the file and page it comes from.
        </p>
        {messages.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setConfirmClear(true)}>
            <Trash2 size={14} aria-hidden="true" /> Clear chat
          </Button>
        )}
      </div>

      {messages.length === 0 && loaded && !asking && (
        <div className="flex items-center gap-2 rounded-lg border border-dashed border-line px-4 py-6 text-sm text-ink-muted">
          <MessageSquare size={16} aria-hidden="true" /> No questions yet. For example: "What is the bid security?"
        </div>
      )}

      <ol className="flex flex-col gap-4" aria-label="Saved questions and answers">
        {messages.map(m => (
          <li key={m.id} className="flex flex-col gap-2">
            <div className="self-end max-w-[85%] rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink">{m.question}</div>
            <div className="max-w-[95%] rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink">
              <div className="whitespace-pre-wrap">{m.answer}</div>
              {m.citations.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Sources">
                  {m.citations.map(c => (
                    <Chip key={`${c.file}|${c.page ?? ''}`} title={c.file}>
                      {c.page ? `${c.file} p.${c.page}` : c.file}
                    </Chip>
                  ))}
                </div>
              )}
            </div>
          </li>
        ))}
        {asking && (
          <li className="text-sm text-ink-muted" role="status">
            Reading the documents…
          </li>
        )}
      </ol>
      <div ref={listEndRef} />

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      <form
        className="flex items-end gap-2"
        onSubmit={e => {
          e.preventDefault();
          void ask();
        }}
      >
        <label className="sr-only" htmlFor={`tender-chat-${tender.id}`}>
          Question about this tender's documents
        </label>
        <textarea
          id={`tender-chat-${tender.id}`}
          className={`${FIELD_INPUT_CLASS} min-h-[2.75rem] resize-y`}
          rows={2}
          maxLength={TENDER_CHAT_QUESTION_MAX_CHARS}
          placeholder="Ask a question (Enter to send, Shift+Enter for a new line)"
          value={question}
          disabled={asking}
          onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <Button type="submit" variant="primary" disabled={asking || !question.trim()}>
          <Send size={14} aria-hidden="true" /> Ask
        </Button>
      </form>

      <Dialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="Clear this chat?"
        subtitle="All saved questions and answers for this tender are deleted."
        footer={
          <>
            <Button onClick={() => setConfirmClear(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void clear()}>
              Clear chat
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-muted">The documents are not affected.</p>
      </Dialog>
    </section>
  );
}
