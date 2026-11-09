צור עבורי פרויקט תוכנה חדש שמבוסס על ענן.

חשוב מאוד:
- אל תיצור את הפרויקט רק כתיקייה מקומית על המחשב הזה.
- קוד המקור של הפרויקט חייב להישמר ב-Git Repository מרכזי, כדי שאוכל לגשת אליו ולהמשיך לעבוד עליו מכל מחשב שבו אני מתחבר לחשבון שלי.
- צור Repository פרטי חדש ב-GitHub עבור הפרויקט.
- ה-Repository יהיה מקור האמת המרכזי של כל הפרויקט.
- הגדר את הפרויקט כך שאוכל לפתוח ולעבוד עליו דרך Codex Cloud, ולא רק דרך "This computer".
- בצע Commit ו-Push לכל הקבצים הראשוניים ל-Repository.
- אל תשאיר קבצים חשובים רק בתוך סביבת Codex זמנית או על המחשב המקומי.

שם הפרויקט:
Agent Management Platform

מטרת הפרויקט:
לבנות מערכת מרכזית לניהול Agents, בדומה בקונספט למערכת Agents / Assistants של Grok.

אני רוצה אפליקציית Web מרכזית אחת שבה אפשר ליצור, להגדיר, לנהל ולנטר מספר Agents.

הארכיטקטורה הראשונית צריכה לתמוך בדברים הבאים:

1. Dashboard מרכזי לניהול Agents

הצג רשימה של כל ה-Agents עם:
- שם Agent
- תיאור
- סטטוס: Online / Offline / Error / Disabled
- פעילות אחרונה
- Heartbeat אחרון
- גרסה
- מחשב / מכונה שאליה ה-Agent משויך
- אפשרות Enable / Disable
- אפשרות Restart
- צפייה בלוגים
- צפייה בהגדרות

2. יצירת Agents

אפשר ליצור Agent חדש מתוך ממשק ה-Web.

לכל Agent יהיו:
- שם
- תיאור
- סוג Agent
- Instructions
- Configuration
- מחשבים / מכונות משויכים
- Environment Variables / Secrets
- Schedule במידת הצורך
- Status
- Version
- Logs

3. סוגי Agents

תכנן את המערכת כך שבהמשך נוכל להוסיף סוגים שונים של Agents, לדוגמה:
- Deployment Agent
- Log Monitoring Agent
- Sound Agent
- Backup Monitoring Agent
- Settings Monitoring Agent
- AnyDesk Agent
- Computer Monitoring Agent
- Inventory Agent
- Custom Agent

אל תבנה את המערכת בצורה Hard-Coded רק עבור ה-Agents האלה.

בנה Framework מודולרי שיאפשר להוסיף Agent Types נוספים בעתיד.

4. Central Server / API

צור Backend API מרכזי שה-Agents יוכלו לתקשר איתו.

ה-Agents צריכים להיות מסוגלים:
- להירשם במערכת
- לבצע Authentication בצורה מאובטחת
- לשלוח Heartbeat
- לשלוח Status
- לשלוח Logs
- לקבל Configuration
- לקבל Commands
- לדווח על תוצאות Commands
- לדווח Version
- לדווח Machine Information

5. תקשורת בין השרת ל-Agents

תכנן מנגנון תקשורת מאובטח בין הפלטפורמה המרכזית לבין Agents שמותקנים על מחשבי Windows או Linux מרוחקים.

בשלב הראשון אפשר להשתמש ב:
- HTTPS REST API
- Heartbeat / Polling

אבל תכנן את הארכיטקטורה כך שבעתיד יהיה אפשר להוסיף:
- WebSocket
- תקשורת Real-Time אחרת

6. Web Dashboard

צור Dashboard מודרני ונקי.

התפריט הראשי צריך לכלול בשלב הראשון:
- Dashboard
- Agents
- Machines
- Logs
- Tasks / Commands
- Settings

הממשק צריך להיות מקצועי, ברור ופשוט לתפעול.

7. Machines

צור Inventory מרכזי של מחשבים / מכונות.

לכל Machine יהיו:
- Computer Name
- Operating System
- IP Address
- Agent Version
- Online / Offline
- Last Heartbeat
- Installed Agents
- Tags / Groups
- Notes

8. Logs

צור מערכת Logging מרכזית.

אני צריך להיות מסוגל:
- לראות Logs לפי Agent
- לראות Logs לפי Machine
- לסנן לפי תאריך
- לסנן לפי Severity
- לבצע חיפוש
- לראות Errors

9. Tasks / Commands

השרת צריך להיות מסוגל לשלוח Commands ל-Agents.

יש לשמור:
- Command ID
- Agent
- Machine
- Command Type
- Created Time
- Started Time
- Finished Time
- Status
- Result
- Error במקרה של כשל

10. Authentication

ה-Dashboard חייב לדרוש Authentication.

תכנן את המערכת כך שבעתיד נוכל לתמוך ב:
- Admin Users
- Roles
- Permissions שונים

11. Security

אסור לשמור Secrets ישירות בקוד.

השתמש ב:
- Environment Variables
- Secure Secret Configuration

Authentication של Agents חייב להשתמש ב-Tokens / Credentials מאובטחים.

אסור לחשוף Secrets בתוך Logs.

12. Database

השתמש ב-Database מרכזי אמיתי.

צור Models / Tables לפחות עבור:
- Users
- Agents
- Machines
- Agent Installations
- Agent Configurations
- Heartbeats
- Logs
- Commands
- Command Results

13. מבנה Repository

צור Monorepo מסודר, לדוגמה:

/apps
    /web
    /api

/agents
    /shared
    /windows-agent
    /linux-agent

/packages
    /shared
    /types

/docs

/infrastructure

אם לדעתך יש מבנה טוב יותר, אתה רשאי לבחור מבנה מתאים יותר.

14. Documentation

צור:
- README.md
- Architecture Documentation
- הוראות Local Development
- הוראות Cloud Deployment
- Agent Installation Documentation
- Security Notes
- API Overview

15. Development Workflow

הגדר:
- Git
- .gitignore
- Environment Example Files
- Initial Database Migrations
- Development Scripts
- Build Scripts
- Basic Linting
- Basic Tests

16. דרישת Cloud קריטית

הדרישה הזאת קריטית:

הפרויקט לא יכול להיות תלוי במחשב Windows הספציפי הזה.

אני צריך להיות מסוגל:
1. להתחבר ל-Codex ממחשב אחר.
2. לפתוח את אותו Repository / Project.
3. להמשיך בדיוק מאותה נקודה.
4. לראות את כל קוד המקור שבוצע לו Commit.
5. להריץ Codex Cloud Tasks חדשים על אותו Repository.

צור והגדר את ה-Git Repository בהתאם.

לפני שאתה כותב את כל האפליקציה, בצע קודם:

1. צור את ה-Repository.
2. צור את הארכיטקטורה הראשונית.
3. צור את מבנה התיקיות של הפרויקט.
4. הוסף Documentation.
5. בצע Commit ו-Push לכל מה שנוצר.
6. אשר לי מה שם ה-Repository ומה ה-Branch.
7. הסבר לי איך אני פותח את אותו פרויקט ממחשב אחר דרך Codex Cloud.

רק לאחר מכן תתחיל לממש את הגרסה הראשונה של המערכת.