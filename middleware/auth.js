// Valida la contraseña del panel (header x-api-password o body.password).
function validatePassword(req, res, next) {
  const token = req.headers['x-api-password'] || (req.body && req.body.password);
  if (!token || token !== process.env.ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Contraseña incorrecta' });
  }
  next();
}

module.exports = { validatePassword };
