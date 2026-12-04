import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

const ToastContext = createContext<(text: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  const timer = useRef(0);
  const show = useCallback((value: string) => {
    setText(value);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setText(''), 3000);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {text && (
        <div role="status" className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-navy px-5 py-3 font-medium text-white shadow-pop">{text}</div>
      )}
    </ToastContext.Provider>
  );
}
