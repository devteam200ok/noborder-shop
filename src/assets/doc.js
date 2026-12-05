// Printable quote documents: the print button. The consignee box is typed into
// by the seller before printing and is never saved.
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-print]')) window.print();
});
