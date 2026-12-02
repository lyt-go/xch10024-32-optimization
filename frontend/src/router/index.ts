import { createRouter, createWebHistory } from 'vue-router'

import InboxDetailView from '@/views/InboxDetailView.vue'
import InboxView from '@/views/InboxView.vue'
import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/inbox', name: 'inbox', component: InboxView },
    { path: '/inbox/:requestId', name: 'inbox-detail', component: InboxDetailView, props: true },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
