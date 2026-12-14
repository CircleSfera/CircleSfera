import { Link } from 'react-router-dom';
import { splitTagged } from '../utils/mentions';

interface RichTextProps {
  text: string;
  className?: string;
}

// A #tag anywhere in the text. Mentions follow the shared rule
// (findMentions, circlesfera-shared), the one the server reads.
const HASHTAG = /(#[\wÀ-ÿ]+)/g;

export default function RichText({ text, className = '' }: RichTextProps) {
  if (!text) return null;

  return (
    <span className={`whitespace-pre-wrap wrap-break-word ${className}`}>
      {splitTagged(text, HASHTAG).map((piece) => {
        const key = `rt-${piece.start}`;
        if (piece.kind === 'hashtag') {
          return (
            <Link
              key={key}
              to={`/explore/tags/${piece.text.slice(1)}`}
              className="text-blue-400 hover:text-blue-300 hover:underline font-medium transition-colors"
            >
              {piece.text}
            </Link>
          );
        }
        if (piece.kind === 'mention') {
          return (
            <Link
              key={key}
              to={`/${piece.name}`}
              className="text-purple-400 hover:text-purple-300 hover:underline font-medium transition-colors"
            >
              {piece.text}
            </Link>
          );
        }
        return <span key={key}>{piece.text}</span>;
      })}
    </span>
  );
}
