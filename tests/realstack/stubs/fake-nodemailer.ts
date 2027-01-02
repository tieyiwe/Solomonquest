// Records outgoing mail instead of sending it.
const sent: any[] = ((globalThis as any).__emails ??= []);
export default {
  createTransport() {
    return { sendMail: async (m: any) => { await (globalThis as any).__mailHold; if ((globalThis as any).__mailDown) throw Object.assign(new Error("Invalid login"), { code: "EAUTH", responseCode: 535 }); sent.push(m); return { messageId: "fake" }; }, verify: async () => { if ((globalThis as any).__mailDown) throw Object.assign(new Error("Invalid login"), { code: "EAUTH", responseCode: 535 }); return true; } };
  },
};
export type Transporter = any;
