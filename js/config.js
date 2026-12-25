// إعدادات الاتصال — هذا هو الملف الوحيد الذي قد تحتاج لتعديله.
window.CONFIG = {
  // 'peerjs'  : يعمل فوراً بدون أي إعداد (خادم PeerJS العام المجاني).
  // 'firebase': أكثر ثباتاً على شبكات الجوال. املأ firebase بالأسفل ثم غيّر القيمة.
  transport: 'peerjs',

  firebase: {
    apiKey: '',
    authDomain: '',
    databaseURL: '',   // مثال: https://xxxx-default-rtdb.europe-west1.firebasedatabase.app
    projectId: '',
    appId: ''
  },

  // اختياري: خوادم STUN/TURN خاصة بك لـ PeerJS (اتركها null لاستخدام الافتراضي)
  iceServers: null
};
