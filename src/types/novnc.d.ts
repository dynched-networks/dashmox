declare module '@novnc/novnc' {
  export interface RfbCredentials {
    username?: string;
    password?: string;
    target?: string;
  }

  export interface RfbOptions {
    shared?: boolean;
    credentials?: RfbCredentials;
    repeaterID?: string;
    wsProtocols?: string[];
  }

  export interface RfbEvent extends Event {
    detail?: {
      clean?: boolean;
      reason?: string;
      status?: number;
      [key: string]: unknown;
    };
  }

  export default class RFB {
    constructor(target: HTMLElement, url: string, options?: RfbOptions);
    background: string;
    clipViewport: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    focusOnClick: boolean;
    viewOnly: boolean;
    addEventListener(type: string, listener: (event: RfbEvent) => void): void;
    removeEventListener(type: string, listener: (event: RfbEvent) => void): void;
    disconnect(): void;
    focus(options?: FocusOptions): void;
    sendCtrlAltDel(): void;
    clipboardPasteFrom(text: string): void;
  }
}
