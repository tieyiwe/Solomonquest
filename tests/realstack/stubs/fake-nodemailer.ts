// Records outgoing mail instead of sending it.
const sent: any[] = ((globalThis as any).__emails ??= []);
export default {
  createTransport() {
    return { sendMail: async (m: any) => { sent.push(m); return { messageId: "fake" }; }, verify: async () => true };
  },
};
export type Transporter = any;
