import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth.js';
export default function ProtectedRoute() {
  const { session, loading, lastPortal } = useAuth();
  if (loading) return <main className="center">Loading workspace...</main>;
  return session ? <Outlet /> : <Navigate to={lastPortal === 'retail' ? '/retail/login' : '/login'} replace />;
}
