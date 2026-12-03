import 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'ctm-phone-embed': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & { access?: string; refresh?: string; auto?: string };
    }
  }
}
