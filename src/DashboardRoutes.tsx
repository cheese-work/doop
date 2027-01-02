import { Home } from './pages/Home'
import { Community } from './pages/Community'
import { Changelog } from './pages/Changelog'
import { Settings } from './pages/Settings'
import { Admin } from './pages/Admin'
import { Automations } from './pages/Automations'
import { AutomationEditor } from './pages/AutomationEditor'
import { Integrations } from './pages/Integrations'
import { Workspace } from './pages/Workspace'

export default function DashboardRoutes({ path }: { path: string }) {
  return path.startsWith('/admin') ? (
    <Admin />
  ) : path.startsWith('/settings') ? (
    <Settings />
  ) : path === '/changelog' ? (
    <Changelog />
  ) : path.startsWith('/community') ? (
    <Community />
  ) : path.startsWith('/integrations') ? (
    <Integrations />
  ) : path.match(/^\/w\/([^/]+)/) ? (
    <Workspace workspaceId={path.match(/^\/w\/([^/]+)/)![1]!} key={path} />
  ) : path.match(/^\/automations\/([^/]+)/) ? (
    <AutomationEditor automationId={path.match(/^\/automations\/([^/]+)/)![1]!} key={path} />
  ) : path.startsWith('/automations') ? (
    <Automations />
  ) : (
    <Home />
  )
}
