import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout'
import { AuditPage } from './pages/AuditPage'
import { CaseDetail } from './pages/CaseDetail'
import { CaseList } from './pages/CaseList'
import { DocumentPage } from './pages/DocumentPage'
import { NewCase } from './pages/NewCase'
import { NotFound } from './pages/NotFound'

export const AppRoutes = () => (
  <Routes>
    <Route element={<Layout />}>
      <Route index element={<Navigate to="/cases" replace />} />
      <Route path="/cases" element={<CaseList />} />
      <Route path="/cases/new" element={<NewCase />} />
      <Route path="/cases/:caseId" element={<CaseDetail />} />
      <Route path="/cases/:caseId/documents/:documentId" element={<DocumentPage />} />
      <Route path="/audit" element={<AuditPage />} />
      <Route path="*" element={<NotFound />} />
    </Route>
  </Routes>
)

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  )
}
