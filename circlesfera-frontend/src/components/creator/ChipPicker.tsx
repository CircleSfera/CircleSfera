import { X } from 'lucide-react';
import { Select } from '../ui';

interface Props {
  id: string;
  options: readonly { code: string; name: string }[];
  value: string[];
  onChange: (chosen: string[]) => void;
  // The first line of the list, which chooses nothing.
  addLabel: string;
  removeLabel: (name: string) => string;
  // What none chosen means.
  noneLabel: string;
  describedBy?: string;
}

// Several out of a closed list: each one chosen is a chip that is taken off
// with a tap.
export default function ChipPicker({
  id,
  options,
  value,
  onChange,
  addLabel,
  removeLabel,
  noneLabel,
  describedBy,
}: Props) {
  return (
    <div className="space-y-3">
      <Select
        id={id}
        value=""
        aria-describedby={describedBy}
        onChange={(e) => {
          if (e.target.value) onChange([...value, e.target.value]);
        }}
      >
        <option value="">{addLabel}</option>
        {options
          .filter(({ code }) => !value.includes(code))
          .map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
      </Select>
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {value.map((code) => {
            const name =
              options.find((option) => option.code === code)?.name ?? code;
            return (
              <li key={code}>
                <button
                  type="button"
                  onClick={() => onChange(value.filter((c) => c !== code))}
                  aria-label={removeLabel(name)}
                  className="min-h-11 inline-flex items-center gap-2 rounded-full bg-white/10 pl-4 pr-3 text-sm text-white hover:bg-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50"
                >
                  {name}
                  <X size={16} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-white/80">{noneLabel}</p>
      )}
    </div>
  );
}
