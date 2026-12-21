Feature: Monitor render

  @UC-MONITOR-1
  Scenario: I open Traffic
    When I open Traffic
    Then the timeline has an accessible description

  @UC-MONITOR-2
  Scenario: I inspect recurring calls
    When I inspect recurring calls
    Then repeated polling is named

  @UC-MONITOR-3
  Scenario: I inspect unreported connections
    When I inspect unreported connections
    Then I can identify the callers

  @UC-MONITOR-4
  Scenario: I expand a call
    When I expand a call
    Then the row identifies the requester

  @UC-MONITOR-5
  Scenario: I inspect GitHub limits
    When I inspect GitHub limits
    Then the account and application budgets appear
