const pages = {
  'about': {
    title:'About the gallery',
    summary:'Fine decor, collectibles and wealth.',
    sections:[
      ['Our point of view', 'The Assets Gallery curates collectible objects and decorative art for people who value form, story and presence.'],
      ['What we offer', 'The current catalogue focuses on automotive collectible wall art and framed displays. New categories and collections are managed from the store catalogue.']
    ]
  },
  'faq': {
    title:'Frequently asked questions',
    summary:'Practical information about browsing, orders and customer care.',
    sections:[
      ['How do I find a product?', 'Browse Shop all, use the category and collection pages, or search and filter the catalogue. Product pages show current listed price and availability.'],
      ['Which payment methods are available?', 'Cash on delivery is available. Safepay hosted card checkout is shown only when the store administrator has configured the payment service.'],
      ['Where do I see the final amount?', 'The checkout page recalculates the order total using current product prices, stock and the displayed shipping charge before you submit the order.'],
      ['How can I ask about an order?', 'Use the contact form and include your order reference. Do not include card details or passwords in a message.'],
      ['Can I change my account information?', 'Sign in and use the account page to update the profile fields currently supported by the store.']
    ]
  },
  'privacy': {
    title:'Privacy information',
    summary:'What information the current store handles and where to ask about it.',
    sections:[
      ['Information stored', 'The store may save account details, delivery information submitted with orders, order and item records, newsletter email addresses, and messages submitted through the contact form. A browser-generated cart identifier is used for guest cart and wishlist state.'],
      ['Storage and payment', 'Store records are held in the application database. When Safepay hosted checkout is enabled, card details are entered on the payment provider’s hosted page and are not collected in the gallery checkout form.'],
      ['Email and account requests', 'SMTP settings saved through the administrator panel are encrypted using the application encryption key. To request help with your personal information, use the contact form. A formal retention schedule and self-service deletion workflow have not been configured.']
    ]
  },
  'shipping': {
    title:'Shipping information',
    summary:'Please review the shipping amount displayed during checkout.',
    notice:'A complete delivery policy has not yet been approved by the business. Contact the gallery before ordering if you need a delivery estimate, carrier, or special handling confirmed.',
    sections:[
      ['Order charges', 'The checkout summary displays the shipping charge calculated for your order before you place it. The amount shown there is the amount recorded with the order.'],
      ['Delivery expectations', 'A guaranteed delivery timeframe, carrier service, and tracking integration have not been configured. Do not rely on an estimate unless the gallery confirms it for your order.']
    ]
  },
  'returns': {
    title:'Returns and refunds',
    summary:'Return eligibility and refund terms require business confirmation.',
    notice:'A formal returns and refund policy has not yet been provided. Contact the gallery before ordering to confirm the terms that apply to your purchase.',
    sections:[
      ['Before ordering', 'The store does not currently publish a return window, eligibility rules, return-shipping responsibilities, or refund timeline. No such terms are implied by this page.'],
      ['Questions about an order', 'Use the contact form and provide your order reference. Do not send payment-card details.']
    ]
  },
  'cancellation': {
    title:'Cancellation information',
    summary:'Cancellation terms require business confirmation.',
    notice:'A formal cancellation policy has not yet been provided. Contact the gallery as soon as possible if you need to discuss an order.',
    sections:[
      ['Current process', 'The website does not publish cancellation eligibility, timing, or fees. This page does not guarantee that an order can be cancelled.'],
      ['Requesting help', 'Use the contact form with your order reference. The administrator can review the order status and respond.']
    ]
  },
  'terms': {
    title:'Terms and conditions',
    summary:'The business must approve its sales terms before publication.',
    notice:'Complete terms and conditions have not yet been supplied by the business. Contact the gallery to confirm applicable terms before placing an order.',
    sections:[
      ['Catalogue information', 'Product descriptions, images, prices and stock are provided through the live catalogue. The order total and payment method are shown at checkout before submission.'],
      ['Terms not yet defined', 'The store has not configured governing law, dispute resolution, warranty, liability, or other complete sales terms. No legal terms are invented here.']
    ]
  }
};

const pageKey = location.pathname.split('/').pop().replace(/\.html$/, '');
const page = pages[pageKey] || pages.about;
document.title = `${page.title} — The Assets Gallery`;
document.querySelector('meta[name="description"]').content = page.summary;
document.querySelector('link[rel="canonical"]').href = `${location.origin}${location.pathname}`;
document.querySelector('meta[property="og:title"]').content = document.title;
document.querySelector('meta[property="og:description"]').content = page.summary;
document.querySelector('#informationBreadcrumb').textContent = page.title;
document.querySelector('#informationTitle').textContent = page.title;
document.querySelector('#informationSummary').textContent = page.summary;
const notice = document.querySelector('#policyNotice');
if (page.notice) {
  notice.hidden = false;
  notice.textContent = page.notice;
}
const content = document.querySelector('#informationContent');
for (const [headingText, paragraphText] of page.sections) {
  const section = document.createElement('section');
  section.className = 'information-section';
  const heading = document.createElement('h2');
  heading.textContent = headingText;
  const paragraph = document.createElement('p');
  paragraph.textContent = paragraphText;
  section.append(heading, paragraph);
  content.append(section);
}
