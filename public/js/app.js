/**
 * app.js – Home page logic
 * Handles room creation and join form submission
 */

(function () {
  'use strict';

  const createBtn = document.getElementById('createBtn');
  const joinForm = document.getElementById('joinForm');
  const roomInput = document.getElementById('roomInput');

  // Create a new room
  createBtn.addEventListener('click', () => {
    const userId = generateUserId();
    // We navigate to a special URL; the room page will send a 'create-room' message
    window.location.href = `/room/new?user=${userId}`;
  });

  // Join an existing room
  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const roomId = roomInput.value.trim();
    if (!roomId) {
      roomInput.focus();
      return;
    }
    const userId = generateUserId();
    window.location.href = `/room/${encodeURIComponent(roomId)}?user=${userId}`;
  });

  /** Generate a short random user identifier stored in sessionStorage */
  function generateUserId() {
    const id = Math.random().toString(36).substring(2, 10);
    return id;
  }
})();
